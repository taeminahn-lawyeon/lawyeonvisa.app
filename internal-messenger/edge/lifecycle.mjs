const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const actions = new Set(['archive','unarchive','remove','leave']);
const invalid = (status = 400) => Object.assign(new Error('Invalid channel action'), {status});

export async function lifecycleRequest(client, method, url, payload) {
  const channel = url.searchParams.get('channel');
  if (!uuid.test(channel)) throw invalid();
  if (method === 'GET') {
    const {rows} = await client.query('select lawyeon_messenger.channel_lifecycle($1) as state',[channel]);
    return rows[0].state;
  }
  if (method !== 'POST') throw invalid(405);
  const {action,version,member = null} = payload || {};
  if (!actions.has(action) || !Number.isSafeInteger(version) || version < 0 ||
      (action === 'remove' ? !uuid.test(member) : member !== null)) throw invalid();
  const {rows} = await client.query('select lawyeon_messenger.change_channel_lifecycle($1,$2,$3,$4) as state',
    [channel,action,member,version]);
  return rows[0].state;
}
