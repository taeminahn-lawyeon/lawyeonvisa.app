const db = 'lawyeon_messenger';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const invalid = () => Object.assign(new Error('Invalid search query or cursor'),{status:400});
function calendarDate(value) {
  const date = new Date(value+'T00:00:00Z');
  return /^\d{4}-\d\d-\d\d$/u.test(value) && !value.startsWith('0000') && Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0,10)===value;
}

export function parseArchiveSearch(value) {
  const source = typeof value==='string' ? value.trim() : '';
  if (!source || [...source].length>200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/u.test(source)) throw invalid();
  const filters = {terms:new Set(),channels:new Set(),authors:new Set(),files:new Set(),flags:new Set(),after:null,before:null};
  for (let i=0; i<source.length;) {
    while (/\s/u.test(source[i]||'')) i++;
    if (i===source.length) break;
    const literal=source[i]==='"';
    let token='',quoted=false;
    while (i<source.length) {
      const char=source[i++];
      if (char==='\\' && (source[i]==='"' || source[i]==='\\')) token+=source[i++];
      else if (char==='"') quoted=!quoted;
      else if (!quoted && /\s/u.test(char)) break;
      else token+=char;
    }
    if (!token.trim()) continue;
    const modifier=!literal && /^(in|from|filename|has|is|before|after):(.+)$/iu.exec(token);
    if (!modifier) { filters.terms.add(token);continue; }
    const key=modifier[1].toLowerCase(),argument=modifier[2].trim(),flag=(key+':'+argument).toLowerCase();
    if (key==='in' || key==='from' || key==='filename') {
      const name=key==='in' ? argument.replace(/^#/u,'').trim() : key==='from' ? argument.replace(/^@/u,'').trim() : argument;
      if (!name) {filters.terms.add(token);continue;}
      (key==='in' ? filters.channels : key==='from' ? filters.authors : filters.files).add(name);
    } else if (key==='before' || key==='after') {
      if (!calendarDate(argument)) throw invalid();
      if (filters[key]===null || (key==='before' ? argument<filters[key] : argument>filters[key])) filters[key]=argument;
    } else if (['has:file','has:link','has:reaction','has:pin','is:pinned','is:thread','is:saved'].includes(flag)) {
      filters.flags.add(flag==='is:pinned'?'has:pin':flag);
    } else filters.terms.add(token);
  }
  if (![filters.terms,filters.channels,filters.authors,filters.files,filters.flags].some(s=>s.size) && !filters.before && !filters.after) throw invalid();
  return filters;
}

function readCursor(params) {
  const before=params.get('before'),id=params.get('before_id');
  if (before===null && id===null) return null;
  if (!before || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/u.test(before) || !uuid.test(id||'') ||
      !calendarDate(before.slice(0,10))) throw invalid();
  const instant=new Date(before);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString()!==before.slice(0,23)+'Z') throw invalid();
  return {before,id};
}

// Attachment names and excerpts are read again only for the current authorized result page.
async function matchingFiles(client,rows,terms,filenames,privateStorage) {
  if (!rows.length || (!terms.length && !filenames.length)) return new Map();
  const result=await client.query(`select distinct on (f.message_id) f.message_id,f.id,f.name,
      case when hit.position_index>0 then substr(decoded.body,greatest(1,hit.position_index-35),130) end as excerpt
    from ${db}.message_files f
    cross join lateral (select case when cardinality($2::text[])>0 then
      ${privateStorage ? 'case when f.stored_at is not null then f.search_text else ' : ''}
      ${db}.search_attachment_text(f.name,f.bytes) ${privateStorage ? 'end' : ''} end as body) decoded
    cross join lateral (select min(nullif(strpos(lower(decoded.body),lower(term)),0)) as position_index
      from unnest($2::text[]) term) hit
    where f.message_id=any($1::uuid[])
    and (cardinality($3::text[])=0 or exists(select 1 from unnest($3::text[]) v where strpos(lower(f.name),lower(v))>0))
    and (hit.position_index>0 or exists(select 1 from unnest($2::text[] || $3::text[]) v where strpos(lower(f.name),lower(v))>0))
    order by f.message_id,(hit.position_index is not null) desc,f.position,f.id`,[rows.map(r=>r.id),terms,filenames]);
  return new Map(result.rows.map(({message_id,...file})=>[message_id,file]));
}

export async function advancedSearch(client,staff,url,{messageProjection,displayName,attachMetadata}) {
  const filter=parseArchiveSearch(url.searchParams.get('q'));
  const cursor=readCursor(url.searchParams), values=[], clauses=[];
  function bind(value) {values.push(value);return '$'+values.length;}
  const selected=url.searchParams.get('channel');
  if(selected!==null) {if(!uuid.test(selected))throw invalid();clauses.push('m.channel_id='+bind(selected)+'::uuid');}
  if(staff.message_actions) clauses.push('m.deleted_at is null');
  if(cursor) clauses.push('(m.created_at,m.id)<('+bind(cursor.before)+'::timestamptz,'+bind(cursor.id)+'::uuid)');
  const terms=[...filter.terms], filenames=[...filter.files], has=key=>filter.flags.has(key);
  let documents='';
  if(terms.length) {
    const wanted=bind(terms);
    documents=`left join lateral (select string_agg(
      lower(sf.name)||chr(1)||coalesce(lower(
        ${staff.private_storage ? 'case when sf.stored_at is not null then sf.search_text else ' : ''}
        ${db}.search_attachment_text(sf.name,sf.bytes) ${staff.private_storage ? 'end' : ''}),''),chr(1)) as text
      from ${db}.message_files sf where sf.channel_id=m.channel_id and sf.message_id=m.id
        and exists(select 1 from unnest(${wanted}::text[]) term where strpos(lower(m.body),lower(term))=0)) docs on true`;
    clauses.push(`not exists(select 1 from unnest(${wanted}::text[]) needle
      where strpos(lower(m.body),lower(needle))=0 and strpos(coalesce(docs.text,''),lower(needle))=0)`);
  }
  if(filter.channels.size) {
    const requested=bind([...filter.channels]),actor=bind(staff.id);
    clauses.push(`exists(select 1 from unnest(${requested}::text[]) v where
      (c.kind<>'direct' and lower(c.name)=lower(v)) or (c.kind='direct' and exists(
        select 1 from jsonb_array_elements(${db}.channel_info(c.id)->'members') person
        where person->>'id'<>${actor}::text and lower(person->>'name')=lower(v))))`);
  }
  if(filter.authors.size) clauses.push(`exists(select 1 from unnest(${bind([...filter.authors])}::text[]) v
    where lower(${db}.visible_author(m.channel_id,m.id))=lower(v))`);
  if(filenames.length) clauses.push(`exists(select 1 from ${db}.message_files f,unnest(${bind(filenames)}::text[]) v
    where f.channel_id=m.channel_id and f.message_id=m.id and strpos(lower(f.name),lower(v))>0)`);
  if(has('has:file')) clauses.push(`exists(select 1 from ${db}.message_files f where f.channel_id=m.channel_id and f.message_id=m.id)`);
  if(has('has:link')) clauses.push(`m.body ~* 'https?://[^[:space:]<>"'']+'`);
  if(has('has:reaction')) clauses.push(`exists(select 1 from ${db}.reactions r where r.channel_id=m.channel_id and r.message_id=m.id)`);
  if(has('has:pin')) clauses.push(staff.message_actions ?
    `exists(select 1 from ${db}.message_pins p where p.channel_id=m.channel_id and p.message_id=m.id)` : 'false');
  if(has('is:saved')) clauses.push(staff.message_actions ?
    `exists(select 1 from ${db}.message_saves p where p.channel_id=m.channel_id and p.message_id=m.id and p.staff_id=${bind(staff.id)}::uuid)` : 'false');
  if(has('is:thread')) clauses.push(`(m.parent_id is not null or exists(select 1 from ${db}.messages r
    where r.channel_id=m.channel_id and r.parent_id=m.id ${staff.message_actions?'and r.deleted_at is null':''}))`);
  if(filter.after) clauses.push(`m.created_at >= (${bind(filter.after)}::date::timestamp at time zone 'Asia/Seoul')`);
  if(filter.before) clauses.push(`m.created_at < (${bind(filter.before)}::date::timestamp at time zone 'Asia/Seoul')`);
  const {rows}=await client.query(`select ${messageProjection(staff)},c.kind,c.name,
    case when c.kind='direct' then ${db}.channel_info(c.id)->'members' end as members,
    to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as search_time
    from ${db}.messages m join ${db}.channels c on c.id=m.channel_id ${documents}
    where ${clauses.join(' and ')} order by m.created_at desc,m.id desc limit 51`,values);
  const more=rows.length>50;if(more)rows.pop();
  const last=rows.at(-1);
  const snippets=await matchingFiles(client,rows,terms,filenames,staff.private_storage);
  const hydrated=await attachMetadata(client,rows);
  const messages=hydrated.map(({kind,name,members,search_time,...message})=>({
    ...message,channel_name:displayName({kind,name,members},staff.id),matched_file:snippets.get(message.id)||null
  }));
  return {messages,next:more?{before:last.search_time,before_id:last.id}:null};
}
