const schema = 'lawyeon_messenger';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const invalid = (status = 400) => Object.assign(new Error('Invalid channel work request'), {status});
// A JSON client may escape a supplementary character as two six-byte Unicode escapes.
export const channelWorkRequestLimit = 256 * 1024;

function identifier(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid();
  return value;
}
function revision(value, minimum) {
  if (!Number.isSafeInteger(value) || value < minimum) throw invalid();
  return value;
}
function textValue(value, limit) {
  if (typeof value !== 'string' || [...value].length > limit || /[\u0000\ud800-\udfff]/u.test(value)) throw invalid();
  return value;
}
function calendarDate(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw invalid();
  const date = new Date(value+'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw invalid();
  return value;
}
function taskFields(payload, creating) {
  const title = textValue(typeof payload.title === 'string' ? payload.title.trim() : payload.title, 240);
  if (!title) throw invalid();
  const assignee = creating && payload.assignee_id === undefined ? null : payload.assignee_id;
  const due = creating && payload.due_date === undefined ? null : payload.due_date;
  return [title, assignee === null ? null : identifier(assignee), calendarDate(due)];
}
async function snapshot(client, query, parameters, field) {
  const {rows} = await client.query(query, parameters);
  return {[field]: rows[0].value};
}
async function listTasks(client, channel, params) {
  const before = params.get('before'), beforeId = params.get('before_id');
  if (before !== null || beforeId !== null) {
    identifier(beforeId);
    if (before === null || !instant.test(before) || before.startsWith('0000')) throw invalid();
    const date = new Date(before);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== before.slice(0,23)+'Z') throw invalid();
  }
  const {rows} = await client.query(`select t.id,t.channel_id,t.title,t.assignee_id,to_char(t.due_date,'YYYY-MM-DD') as due_date,
      t.completed,t.created_by,to_char(t.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
      t.updated_by,t.updated_at,t.version
    from ${schema}.list_channel_tasks($1) t
    where $2::timestamptz is null or (t.created_at,t.id)<($2::timestamptz,$3::uuid)
    order by t.created_at desc,t.id desc limit 51`, [channel,before,beforeId]);
  const more = rows.length > 50;
  if (more) rows.pop();
  const last = rows.at(-1);
  return {tasks:rows.map(row => ({...row,version:Number(row.version)})), next:more ? {before:last.created_at,before_id:last.id} : null};
}

// workspaceRequest verifies that the authenticated actor can see channel before dispatching.
// Each SQL function checks its own target and required membership and posting rights.
export async function channelWorkRequest(client, channel, method, params, payload) {
  if (method === 'GET') {
    if (params.get('view') === 'canvas') {
      return snapshot(client,`select ${schema}.get_channel_canvas($1) as value`,[channel],'canvas');
    }
    if (params.get('view') === 'tasks') return listTasks(client,channel,params);
    throw invalid();
  }
  if (method !== 'POST') throw invalid(405);
  switch (payload?.action) {
    case 'save-canvas':
      return snapshot(client,`select ${schema}.set_channel_canvas($1,$2,$3) as value`,
        [channel,textValue(payload.body,20000),revision(payload.version,0)],'canvas');
    case 'create-task':
      return snapshot(client,`select ${schema}.create_channel_task($1,$2,$3,$4,$5) as value`,
        [channel,identifier(payload.request_id),...taskFields(payload,true)],'task');
    case 'update-task':
      if (typeof payload.completed !== 'boolean') throw invalid();
      return snapshot(client,`select ${schema}.update_channel_task($1,$2,$3,$4,$5,$6,$7) as value`,
        [channel,identifier(payload.id),revision(payload.version,1),...taskFields(payload,false),payload.completed],'task');
    case 'delete-task':
      return snapshot(client,`select ${schema}.delete_channel_task($1,$2,$3) as value`,
        [channel,identifier(payload.id),revision(payload.version,1)],'task');
    default:
      throw invalid();
  }
}
