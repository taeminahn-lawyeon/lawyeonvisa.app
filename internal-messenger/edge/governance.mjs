const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bigint = /^[1-9]\d{0,18}$/;
const invalid = (status = 400) => Object.assign(new Error('Invalid governance request'),{status});
function validKey(value) {
  return typeof value === 'string' && bigint.test(value) && BigInt(value) <= 9223372036854775807n;
}
export async function governanceRequest(client,channel,method,params,payload) {
  if (!uuid.test(channel)) throw invalid();
  if (method === 'GET') {
    const view = params.get('view') || 'state';
    if (view === 'state') {
      const {rows} = await client.query('select lawyeon_messenger.matter_governance($1) as result',[channel]);
      return rows[0].result;
    }
    if (view === 'events') {
      const before = params.get('before'), scope = params.get('scope') || 'room';
      if ((before !== null && !validKey(before)) || !['room','workspace'].includes(scope)) throw invalid();
      const {rows} = await client.query('select * from lawyeon_messenger.governance_events($1,$2,$3)',[channel,scope === 'workspace',before]);
      const more = rows.length > 50;
      if (more) rows.pop();
      return {events:rows,next:more ? String(rows.at(-1).id) : null};
    }
    if (view === 'export') {
      const ticket = params.get('ticket'), after = params.get('after');
      if (!validKey(ticket) || (after !== null && !uuid.test(after))) throw invalid();
      const {rows} = await client.query('select lawyeon_messenger.matter_export_page($1,$2,$3) as result',[channel,ticket,after]);
      return rows[0].result;
    }
    throw invalid();
  }
  if (method !== 'POST') throw invalid(405);
  if (payload?.action === 'export') {
    const {rows} = await client.query('select lawyeon_messenger.begin_matter_export($1) as result',[channel]);
    return rows[0].result;
  }
  if (payload?.action !== 'hold' || typeof payload.held !== 'boolean' ||
      !Number.isSafeInteger(payload.version) || payload.version < 0 || typeof payload.expectedName !== 'string' ||
      !payload.expectedName.length || [...payload.expectedName].length > 100) throw invalid();
  const {rows} = await client.query('select lawyeon_messenger.set_matter_hold($1,$2,$3,$4) as result',
    [channel,payload.held,payload.version,payload.expectedName]);
  return rows[0].result;
}
