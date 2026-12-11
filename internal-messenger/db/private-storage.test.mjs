import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createPrivateStorage } from '../edge/private-storage.mjs';

const url = 'https://gqistzsergddnpcvuzba.supabase.co';
const key = 'dummy-key-for-local-tests';
const bucket = 'erp-attachments';
const id = 'd631d473-7c96-4ea5-b522-20252a371a33';
const path = 'v1/' + id;
const sizeLimit = 10485760;
const config = {id:bucket, name:bucket, public:false, file_size_limit:sizeLimit};
const bytes = Buffer.from([0, 12, 255, 128, 1]);
const size = bytes.length;
const checksum = createHash('sha256').update(bytes).digest();
const file = [id, bytes, size, checksum];
const stale = Buffer.from([0, 12, 255, 128, 2]);
const rejected = promise => assert.rejects(promise, error =>
  error.status === 503 && error.message === 'Attachment storage unavailable' && !error.cause);

function mock(responses, overrides = {}) {
  const calls = [];
  const request = async (target, options) => {
    calls.push({target, ...options});
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return {calls, storage:createPrivateStorage({url, key, ...overrides, request})};
}

test('bootstraps a private scoped bucket and rechecks the actual settings', async () => {
  const {storage,calls} = mock([new Response(null,{status:404}), Response.json({}), Response.json(config)]);
  assert.equal(await storage.ensureBucket(),true);
  assert.deepEqual(calls.map(c=>[c.method,c.target]), [
    ['GET',url+'/storage/v1/bucket/'+bucket],
    ['POST',url+'/storage/v1/bucket'],
    ['GET',url+'/storage/v1/bucket/'+bucket]
  ]);
  assert.deepEqual(JSON.parse(calls[1].body),config);
  const racing = mock([Response.json({statusCode:'404'},{status:400}), new Response(null,{status:409}),
    Response.json({...config,public:true})]);
  await rejected(racing.storage.ensureBucket());
  assert.equal(racing.calls.length,3);
});

test('refuses a public, oversized, wrong, or malformed bucket before uploading', async () => {
  for (const change of [{public:true},{public:null},{file_size_limit:null},{file_size_limit:sizeLimit+1},{name:'other'}]) {
    const {storage,calls} = mock([Response.json({...config,...change})]);
    await rejected(storage.putVerified(...file));
    assert.equal(calls.length,1);
  }
});

test('upload is immutable, scoped to the fixed origin, verified by authenticated readback', async () => {
  const {storage,calls} = mock([Response.json(config),Response.json({}),new Response(bytes)],{url:url+'/'});
  assert.equal(await storage.putVerified(...file),true);
  assert.equal(calls.length,3);
  for (const call of calls) {
    assert.equal(call.headers.Authorization,'Bearer '+key);
    assert.equal(call.headers.apikey,key);
    assert.equal(call.credentials,'omit');
    assert.equal(call.redirect,'error');
    assert.ok(call.signal instanceof AbortSignal);
  }
  assert.equal(calls[1].target,url+'/storage/v1/object/'+bucket+'/'+path);
  assert.equal(calls[1].method,'POST');
  assert.equal(calls[1].headers['x-upsert'],'false');
  assert.equal(calls[1].headers['Content-Type'],'application/octet-stream');
  assert.deepEqual(calls[1].body,bytes);
  assert.equal(calls[2].target,url+'/storage/v1/object/authenticated/'+bucket+'/'+path);
  assert.equal(calls[2].method,'GET');
});

test('an existing object is accepted only when its full contents match', async () => {
  for (const status of [400,409]) {
    for (const data of [bytes,stale]) {
      const {storage,calls} = mock([Response.json(config),Response.json({statusCode:'409'},{status}),new Response(data)]);
      const result = storage.putVerified(...file);
      if (data===bytes) assert.equal(await result,true);
      else await rejected(result);
      assert.equal(calls.length,3);
    }
  }
});

test('rejects untrusted destinations, invalid keys, paths, metadata and input corruption before any requests', async () => {
  for (const overrides of [{url:undefined},{url:url+'.example.org'},{url:url+'/?x=1'},{url:'http://localhost'},{key:''},{key:undefined}]) {
    const {storage,calls} = mock([],overrides);
    await rejected(storage.ensureBucket());
    await rejected(storage.readVerified(id,size,checksum));
    await rejected(storage.remove(id));
    assert.equal(calls.length,0);
  }
  const {storage,calls}=mock([]);
  for (const bad of [null,'',id.toUpperCase(),id+'/../x','v1/',id+'?path=x']) {
    await rejected(storage.putVerified(bad,bytes,size,checksum));
    await rejected(storage.readVerified(bad,size,checksum));
    await rejected(storage.remove(bad));
  }
  for (const n of [0,-1,sizeLimit+1,NaN,'5',1.1]) await rejected(storage.readVerified(id,n,checksum));
  await rejected(storage.readVerified(id,size,Buffer.alloc(31)));
  await rejected(storage.putVerified(id,stale,size,checksum));
  await rejected(storage.putVerified(id,bytes,size-1,checksum));
  assert.equal(calls.length,0);
});

test('reads return verified binary data only, fail closed on corruption, partial data, oversized bodies and transport errors', async () => {
  const {storage} = mock([new Response(bytes)]);
  assert.deepEqual(await storage.readVerified(id,size,new Uint8Array(checksum)),bytes);
  for (const response of [new Response(stale),new Response(bytes.subarray(1)),
    new Response(bytes,{status:206}),new Response(bytes,{headers:{'Content-Length':String(size+1)}}),
    new Response(Buffer.concat([bytes,bytes])),new Response(key,{status:403}),
    new Error('Network failed '+key),new DOMException(key,'TimeoutError')]) {
    await rejected(mock([response]).storage.readVerified(id,size,checksum));
  }
});

test('orphan cleanup requests only a single exact key, accepting already-removed retries', async () => {
  for (const result of [[{bucket_id:bucket,name:path}],[]]) {
    const {storage,calls}=mock([Response.json(result)]);
    assert.equal(await storage.remove(id),true);
    assert.equal(calls.length,1);
    assert.equal(calls[0].method,'DELETE');
    assert.equal(calls[0].target,url+'/storage/v1/object/'+bucket);
    assert.deepEqual(JSON.parse(calls[0].body),{prefixes:[path]});
  }
  for (const response of [Response.json([{bucket_id:bucket,name:'other'}]),Response.json({}),new Response(null,{status:403})]) {
    await rejected(mock([response]).storage.remove(id));
  }
});
