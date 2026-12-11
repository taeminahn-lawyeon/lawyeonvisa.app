import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

export const fileLimits = Object.freeze({ max_files: 4, max_total_bytes: 10 * 1024 * 1024 });
// Account for four base64 padding boundaries, the message, escaped filenames and JSON framing.
export const messageRequestLimit = 4 * Math.ceil(fileLimits.max_total_bytes / 3) + 128 * 1024;

function invalid(status = 400) {
  return Object.assign(new Error('Invalid attachment'), { status });
}

export function parseFiles(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw invalid();
  if (input.length > fileLimits.max_files) throw invalid(413);
  let remaining = fileLimits.max_total_bytes;
  return input.map(file => {
    if (typeof file?.name !== 'string' || typeof file.data !== 'string') throw invalid();
    const name = file.name.trim().normalize('NFC');
    if (!name || Array.from(name).length > 240 || /[\\/\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name) || name === '.' || name === '..') throw invalid();
    if (file.data.length > 4 * Math.ceil(remaining / 3)) throw invalid(413);
    const bytes = Buffer.from(file.data, 'base64');
    if (bytes.length > remaining) throw invalid(413);
    if (!bytes.length || bytes.toString('base64') !== file.data) throw invalid();
    remaining -= bytes.length;
    return { name, bytes };
  });
}

export async function storeFiles(client, channel, message, files) {
  for (const [position, file] of files.entries()) {
    await client.query(`insert into lawyeon_messenger.message_files (channel_id, message_id, position, name, bytes)
      values ($1, $2, $3, $4, $5)`, [channel, message, position, file.name, file.bytes]);
  }
}

export async function verifyFileRetry(client, message, files) {
  const {rows} = await client.query(`select name, encode(checksum, 'hex') as checksum
    from lawyeon_messenger.message_files where message_id = $1 order by position`, [message]);
  if (rows.length !== files.length || rows.some((row, index) =>
    row.name !== files[index].name || row.checksum !== createHash('sha256').update(files[index].bytes).digest('hex')
  )) throw invalid(409);
}

export async function attachMetadata(client, messages) {
  if (!messages.length) return messages;
  const {rows} = await client.query(`select message_id, id, name, size
    from lawyeon_messenger.message_files where message_id = any($1::uuid[]) order by message_id, position`,
    [messages.map(message => message.id)]);
  const grouped = new Map();
  for (const {message_id, ...file} of rows) {
    if (!grouped.has(message_id)) grouped.set(message_id, []);
    grouped.get(message_id).push(file);
  }
  return messages.map(message => ({
    ...message, body: message.attachment_only ? '' : message.body, attachments: grouped.get(message.id) ?? []
  }));
}

export async function downloadFile(client, channel, fileId, messageActions) {
  const {rows} = await client.query(`select f.id, f.name, f.bytes, f.size, f.checksum
    from lawyeon_messenger.message_files f
    join lawyeon_messenger.messages m on (m.channel_id, m.id) = (f.channel_id, f.message_id)
    where f.channel_id = $1 and f.id = $2 ${messageActions ? 'and m.deleted_at is null' : ''}`, [channel, fileId]);
  if (!rows.length) throw invalid(404);
  return rows[0];
}

// The caller supplies only a single-use capability. The DB chooses the object,
// immutable content, operation and lease. No worker response carries file data.
export async function processAttachment(pool, storage, ticket) {
  if (typeof ticket !== 'string' || !/^[0-9a-f]{64}$/.test(ticket)) throw invalid(403);
  const {rows:[job]}=await pool.query('select * from lawyeon_messenger.take_attachment($1)',[ticket]);
  if (!job) throw invalid(403);
  try {
    const ok=job.removing
      ? await storage.remove(job.file_id)
      : await storage.putVerified(job.file_id,job.bytes,job.size,job.checksum);
    if (ok!==true) throw invalid(503);
    const {rows:[finished]}=await pool.query('select lawyeon_messenger.finish_attachment($1,$2) as ok',
      [job.file_id,job.lease]);
    if (!finished.ok) throw invalid(503);
    return {ok:true};
  } catch {
    // A failed or interrupted transfer retains its source and is retried after lease expiry.
    throw invalid(503);
  }
}

export function fileDisposition(name) {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, symbol => '%' + symbol.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="download"; filename*=UTF-8''${encoded}`;
}
