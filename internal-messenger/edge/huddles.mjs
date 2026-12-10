// Only the authenticated workspace handler can call this function. The DB rechecks room and peer ownership.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid = (status = 400) => Object.assign(new Error('Invalid huddle request'), {status});
export const huddleRequestLimit = 96 * 1024;

function peerId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid();
  return value;
}
function flag(value) {
  if (value === undefined) return null;
  if (typeof value !== 'boolean') throw invalid();
  return value;
}

export async function huddleRequest(client, channel, method, params, body) {
  let action = 'status', peer = null, to = null, signal = null, description = null, ack = [];
  let muted = null, camera = null, sharing = null;
  if (method === 'POST') {
    action = body?.action;
    if (!['join','poll','signal','leave'].includes(action)) throw invalid();
    peer = peerId(body.peer);
    if (action === 'signal') {
      to = peerId(body.to); signal = peerId(body.signal);
      const input = body.description;
      if (!input || !['offer','answer'].includes(input.type) || typeof input.sdp !== 'string' ||
          !input.sdp.startsWith('v=0') || input.sdp.includes('\u0000') || new TextEncoder().encode(input.sdp).length > 62000) throw invalid();
      description = JSON.stringify({type:input.type,sdp:input.sdp});
    }
    if (action === 'poll' || action === 'join') {
      if (body.ack !== undefined && (!Array.isArray(body.ack) || body.ack.length > 100)) throw invalid();
      ack = (body.ack || []).map(peerId);
      muted = flag(body.muted); camera = flag(body.camera); sharing = flag(body.sharing);
    }
  } else if (method !== 'GET') throw invalid(405);
  const {rows} = await client.query(
    'select lawyeon_messenger.huddle_exchange($1,$2,$3,$4,$5,$6::jsonb,$7::uuid[],$8,$9,$10) as value',
    [channel,action,peer,to,signal,description,ack,muted,camera,sharing]);
  return rows[0].value;
}
