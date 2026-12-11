import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';

const project = 'https://gqistzsergddnpcvuzba.supabase.co';
const bucket = 'erp-attachments';
const maxSize = 10 * 1024 * 1024;
const unavailable = () => Object.assign(new Error('Attachment storage unavailable'), {status:503});

function objectKey(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw unavailable();
  return 'v1/' + id;
}

function verify(bytes, size, checksum) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== size ||
      !timingSafeEqual(createHash('sha256').update(bytes).digest(), checksum)) throw unavailable();
}

// Bound both JSON replies and streamed files, including responses without a Content-Length.
async function readBody(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw unavailable();
  }
  const result = Buffer.alloc(limit);
  let length = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      if (length + chunk.length > limit) throw unavailable();
      result.set(chunk, length);
      length += chunk.length;
    }
  }
  return result.subarray(0, length);
}

// The service credential is confined to the server. No caller chooses the bucket, URL or headers.
export function createPrivateStorage({url, key, request = fetch} = {}) {
  const guarded = fn => async (...args) => {
    try {
      if ((url !== project && url !== project + '/') || typeof key !== 'string' || !key.trim()) throw unavailable();
      return await fn(...args);
    } catch {
      // Even transport errors may contain a URL or headers. Do not include their cause.
      throw unavailable();
    }
  };

  async function send(method, path, data) {
    const headers = {apikey:key, Authorization:'Bearer ' + key};
    const binary = data instanceof Uint8Array;
    if (data !== undefined) headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json';
    if (binary) {
      headers['x-upsert'] = 'false';
      headers['Cache-Control'] = 'private, no-store';
    }
    return request(project + '/storage/v1/' + path, {
      method, headers, body:binary ? data : JSON.stringify(data),
      redirect:'error', credentials:'omit', signal:AbortSignal.timeout(12000)
    });
  }
  async function metadata(response) {
    return JSON.parse((await readBody(response, 16384)).toString('utf8'));
  }
  async function acceptUpload(response) {
    // The legacy API also reports duplicates as HTTP 400 with a 409 in its JSON body.
    if (response.ok || response.status === 409) {
      await response.body?.cancel();
      return;
    }
    if (response.status === 400) {
      const error = await metadata(response);
      if (Number(error.statusCode) === 409 || error.error === 'Duplicate') return;
    }
    throw unavailable();
  }
  async function ensureBucket() {
    const get = () => send('GET', 'bucket/' + bucket);
    let response = await get();
    if (!response.ok) {
      if (response.status === 404) await response.body?.cancel();
      else if (response.status !== 400 || Number((await metadata(response)).statusCode) !== 404) throw unavailable();
      await acceptUpload(await send('POST', 'bucket', {id:bucket, name:bucket, public:false, file_size_limit:maxSize}));
      response = await get();
    }
    if (!response.ok) throw unavailable();
    const info = await metadata(response);
    if (info.id !== bucket || info.name !== bucket || info.public !== false ||
        Number(info.file_size_limit) !== maxSize) throw unavailable();
    return true;
  }
  function validate(id, size, checksum) {
    if (!Number.isSafeInteger(size) || size < 1 || size > maxSize ||
        !(checksum instanceof Uint8Array) || checksum.length !== 32) throw unavailable();
    return bucket + '/' + objectKey(id);
  }
  async function readVerified(id, size, checksum) {
    const path = validate(id, size, checksum);
    const response = await send('GET', 'object/authenticated/' + path);
    if (response.status !== 200) {
      await response.body?.cancel();
      throw unavailable();
    }
    const bytes = await readBody(response, size);
    verify(bytes, size, checksum);
    return bytes;
  }
  async function putVerified(id, bytes, size, checksum) {
    const path = validate(id, size, checksum);
    verify(bytes, size, checksum);
    await ensureBucket();
    await acceptUpload(await send('POST', 'object/' + path, bytes));
    // A duplicate is safe only after a complete authenticated read and digest comparison.
    await readVerified(id, size, checksum);
    return true;
  }
  async function remove(id) {
    const path = objectKey(id);
    const response = await send('DELETE', 'object/' + bucket, {prefixes:[path]});
    if (response.status !== 200) throw unavailable();
    const deleted = await metadata(response);
    // A retry after a successful delete returns an empty array.
    if (!Array.isArray(deleted) || deleted.length > 1 ||
        deleted.some(row => row.name !== path || row.bucket_id !== bucket)) throw unavailable();
    return true;
  }
  return {
    ensureBucket:guarded(ensureBucket), putVerified:guarded(putVerified),
    readVerified:guarded(readVerified), remove:guarded(remove)
  };
}
