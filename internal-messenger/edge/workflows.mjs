const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid = (status = 400) => Object.assign(new Error('Invalid workflow request'), {status});
// Up to five 12,000-character message steps, including JSON-escaped supplementary characters.
export const workflowsRequestLimit = 768 * 1024;

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > max || /[\u0000\ud800-\udfff]/u.test(value)) throw invalid();
}

export async function workflowRequest(client, channel, method, url, payload) {
  if (!uuid.test(channel)) throw invalid();
  if (method === 'GET') {
    const raw = url.searchParams.get('offset') ?? '0';
    if (!/^\d{1,10}$/u.test(raw) || Number(raw) > 2147483647) throw invalid();
    const {rows} = await client.query('select lawyeon_messenger.list_workflows($1,$2) as result',[channel,Number(raw)]);
    return rows[0].result;
  }
  if (method !== 'POST') throw invalid(405);
  if (!payload || typeof payload !== 'object' || !uuid.test(payload.id)) throw invalid();
  if (payload.action === 'run') {
    if (!uuid.test(payload.request_id)) throw invalid();
  } else {
    if (!['save','delete'].includes(payload.action) || !Number.isSafeInteger(payload.version) ||
        payload.version < 0 || payload.version > 2147483647) throw invalid();
    if (payload.action === 'save') {
      text(payload.name,100);
      if (!['manual','message_contains'].includes(payload.trigger) || typeof payload.enabled !== 'boolean' ||
          !Array.isArray(payload.steps) || payload.steps.length < 1 || payload.steps.length > 5) throw invalid();
      if (payload.trigger === 'message_contains') text(payload.phrase,120);
      for (const step of payload.steps) {
        if (!step || !['message','task'].includes(step.type) || Object.keys(step).some(key => !['type','text'].includes(key))) throw invalid();
        text(step.text,step.type === 'task' ? 240 : 12000);
      }
    }
  }
  const {rows} = await client.query('select lawyeon_messenger.workflow_action($1,$2::jsonb) as result',
    [channel,JSON.stringify(payload)]);
  return rows[0].result;
}
