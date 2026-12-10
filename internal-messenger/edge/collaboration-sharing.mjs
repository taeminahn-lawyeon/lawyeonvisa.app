const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid = () => Object.assign(new Error('Invalid sharing request'), {status:400});
function id(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid();
  return value;
}
async function direct(client, recipients) {
  if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 8) throw invalid();
  const members = recipients.map(id);
  const {rows} = await client.query('select lawyeon_messenger.open_direct_conversation($1::uuid[]) as id',[members]);
  return rows[0].id;
}

export async function sharingRequest(client, payload) {
  if (payload?.action === 'direct') return {id:await direct(client,payload.recipients)};
  if (payload?.action !== 'forward') throw invalid();
  const sourceChannel = id(payload.source_channel), source = id(payload.source), requestId = id(payload.request_id);
  if (typeof payload.comment !== 'string' || payload.comment.length > 12000 ||
      /[\u0000\ud800-\udfff]/u.test(payload.comment) || Boolean(payload.destination) === Boolean(payload.recipient)) throw invalid();
  const destination = payload.recipient ? await direct(client,[payload.recipient]) : id(payload.destination);
  const {rows} = await client.query('select lawyeon_messenger.forward_message($1,$2,$3,$4,$5) as id',
    [sourceChannel,source,destination,payload.comment.trim(),requestId]);
  return {...rows[0], channel_id:destination};
}

export async function attachForwarded(client, rows) {
  if (!rows.length) return rows;
  const result = await client.query('select message_id,preview from lawyeon_messenger.forward_previews($1::uuid[])',
    [rows.map(row => row.id)]);
  const previews = new Map(result.rows.map(row => [row.message_id,row.preview]));
  for (const row of rows) if (previews.has(row.id)) row.forwarded = previews.get(row.id);
  return rows;
}
