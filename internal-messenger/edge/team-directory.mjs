const reject = (status=400) => Object.assign(new Error('Invalid team directory request'),{status});
const expiry = new Set([-1,0,30,60,240,1440,10080]);
const emojiShape = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)$/u;
function field(value,limit) {
  if (typeof value!=='string' || [...value].length>limit || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)) throw reject();
  return value.trim();
}
function only(input,keys) {
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>!keys.includes(key))) throw reject();
}
export async function teamDirectoryRequest(client,method,url,payload,staff) {
  if (method==='GET') {
    const {rows}=await client.query('select lawyeon_messenger.team_directory_profiles() as people');
    return {people:rows[0].people};
  }
  if (method!=='POST') throw reject(405);
  if (payload?.action==='heartbeat') {
    only(payload,['action','time_zone']);
    const zone=payload.time_zone == null ? null : field(payload.time_zone,80);
    if (zone!==null && !/^[a-z0-9_+./-]+$/i.test(zone)) throw reject();
    await client.query('select lawyeon_messenger.team_presence_heartbeat($1)',[zone]);
    return {ok:true};
  }
  if (payload?.action!=='save') throw reject();
  if (!staff?.can_manage_staff || !staff.profile_admin_api) throw reject(403);
  if (typeof payload.staff_id!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(payload.staff_id)) throw reject();
  only(payload,['action','staff_id','title','emoji','status','expiry','away','revision']);
  const title=field(payload.title,80), emoji=field(payload.emoji,32), status=field(payload.status,120);
  if ((emoji && !emojiShape.test(emoji)) || !expiry.has(payload.expiry) || typeof payload.away!=='boolean' ||
    !Number.isSafeInteger(payload.revision) || payload.revision<0 || payload.revision>2147483646) throw reject();
  const {rows}=await client.query('select lawyeon_messenger.team_profile_save($1,$2,$3,$4,$5,$6,$7) as result',
    [payload.staff_id,title,emoji,status,payload.expiry,payload.away,payload.revision]);
  return rows[0].result;
}
