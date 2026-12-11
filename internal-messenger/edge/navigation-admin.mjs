const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid = (status=400) => Object.assign(new Error('Invalid navigation request'),{status});

function channelId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid();
  return value;
}

export async function navigationRequest(client,staff,method,payload) {
  if (method === 'GET') {
    const {rows} = await client.query('select lawyeon_messenger.navigation_state() as result');
    return rows[0].result;
  }
  if (method !== 'POST') throw invalid(405);
  if (staff.can_manage_staff !== true) throw invalid(403);
  if (!payload || !Number.isSafeInteger(payload.version) || payload.version < 0) throw invalid();
  const parent = payload.parent == null ? null : channelId(payload.parent);
  const before = payload.before == null ? null : channelId(payload.before);
  const placement = [parent,before,payload.version];
  let result;
  if (payload.action === 'create') {
    if (typeof payload.name !== 'string' || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(payload.name)) throw invalid();
    const name = payload.name.trim();
    if (!name || [...name].length > 100) throw invalid();
    const requestId = channelId(payload.requestId);
    result = await client.query('select lawyeon_messenger.create_navigation_channel($1::text,$2::uuid,$3::uuid,$4::bigint,$5::uuid) as result',
      [name,...placement,requestId]);
  } else if (payload.action === 'move_case') {
    if (!staff.case_order) throw invalid(404);
    const phases=['inquiry','active','closed'];
    if (parent || !phases.includes(payload.phase) || !phases.includes(payload.expectedPhase)) throw invalid();
    const target=channelId(payload.channel);
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 3028))', [target]);
    result=await client.query('select lawyeon_messenger.move_case_channel($1::uuid,$2,$3,$4::uuid,$5::bigint) as result',
      [target,payload.phase,payload.expectedPhase,before,payload.version]);
  } else if (payload.action === 'move') {
    result = await client.query('select lawyeon_messenger.move_navigation_channel($1::uuid,$2::uuid,$3::uuid,$4::bigint) as result',
      [channelId(payload.channel),...placement]);
  } else {
    throw invalid();
  }
  const state = result.rows[0].result;
  if (state.conflict) throw invalid(409);
  return state;
}
