const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = () => Object.assign(new Error('Invalid draft request'), {status:400});
const schema = 'lawyeon_messenger';

export async function readDraft(client, channel, parent) {
  const {rows} = await client.query(`select ${schema}.get_draft($1,$2) as draft`, [channel,parent]);
  return rows[0].draft;
}

export async function writeDraft(client, channel, parent, body, version) {
  if (typeof body !== 'string' || body.length > 12000 || !Number.isSafeInteger(version) || version < 0) throw bad();
  const {rows} = await client.query(`select ${schema}.save_draft($1,$2,$3,$4) as draft`, [channel,parent,body,version]);
  return rows[0].draft;
}

export async function draftRequest(client, method, url, payload) {
  const channel = url.searchParams.get('channel'), parent = url.searchParams.get('parent');
  if (channel === null && method === 'GET') {
    const offset = Number(url.searchParams.get('offset') || 0);
    if (parent !== null || !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) throw bad();
    const {rows} = await client.query(`select channel_id,parent_id,body,version,updated_at from ${schema}.list_drafts()
      order by updated_at desc, channel_id, parent_id nulls first limit 51 offset $1`, [offset]);
    const more = rows.length > 50;
    if (more) rows.pop();
    // The Postgres bigint parser returns strings. Browsers send a safe JSON integer for compare-and-swap.
    return {drafts: rows.map(row => ({...row,version:Number(row.version)})), next: more ? offset + 50 : null};
  }
  if (!validId.test(channel) || (parent !== null && !validId.test(parent))) throw bad();
  if (method === 'POST') return writeDraft(client, channel, parent, payload?.body, payload?.version);
  if (method !== 'GET') throw Object.assign(new Error('Unsupported method'), {status:405});
  return readDraft(client,channel,parent);
}
