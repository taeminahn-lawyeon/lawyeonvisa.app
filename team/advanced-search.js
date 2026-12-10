(() => {
  'use strict';
  function element(tag,cls,text) {
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function button(label,cls,act) {
    const el=element('button',cls,label);el.type='button';el.addEventListener('click',act);return el;
  }
  function tokens(text) {return text.match(/(?:[^\s"]|"(?:\\.|[^"\\])*(?:"|$))+/gu)||[];}

  function open(app) {
    const modal=app.beginDialog('업무공간 검색'),query=element('input');
    query.type='search';query.maxLength=200;query.placeholder='메시지, 파일 또는 채널 검색';
    const field=element('label','field');field.append(element('span','field-label','검색어'),query);
    const filters=element('details','advanced'),tools=element('div','dialog-actions');
    filters.append(element('summary','','검색 필터'),tools,
      element('p','field-note','여러 단어를 입력하면 모두 포함된 결과를 찾습니다. 정확한 어구는 "따옴표"로 묶어 주세요.'),
      element('p','field-note','채널은 in:"채널 이름", 작성자는 from:"이름", 파일명은 filename:"파일 이름"으로 찾을 수 있습니다.'),
      element('p','field-note','서울 시간 기준 after:2026-01-01은 해당 날짜부터, before:2026-02-01은 해당 날짜 전까지 찾습니다.'),
      element('p','field-note','256KB 이하 UTF-8 텍스트 첨부의 내용도 검색합니다. 지원 형식은 TXT, MD, CSV, TSV, LOG, JSON, YAML입니다.'));
    const options=[['has:file','첨부파일'],['has:link','링크'],['is:thread','스레드'],['has:reaction','반응'],
      ['has:pin','고정한 메시지'],['is:saved','내가 저장한 메시지']];
    const picks=[];
    for(const [flag,name] of options) {
      const check=element('input');check.type='checkbox';
      const label=element('label','member-choice');label.append(check,element('span','',name));tools.append(label);
      check.addEventListener('change',()=>{
        const split=tokens(query.value).filter(token=>token.toLowerCase()!==flag && !(flag==='has:pin'&&token.toLowerCase()==='is:pinned'));
        if(check.checked)split.push(flag);
        const value=split.join(' ');
        if(value.length>query.maxLength){check.checked=false;status.textContent='검색어는 200자까지 입력할 수 있습니다.';return;}
        query.value=value;draw();
      });
      picks.push({check,flag});
    }
    const channelList=element('div','picker-list'),hits=element('div','picker-list'),status=element('p','search-status');
    status.setAttribute('role','status');
    const more=button('결과 더 보기','history-button',()=>load(generation,query.value.trim(),next));
    more.hidden=true;modal.body.append(field,filters,channelList,status,hits,more);
    let generation=0,timer,next=null,seen=new Set();
    async function load(job,value,cursor) {
      if(!modal.current()||job!==generation)return;
      more.disabled=true;more.hidden=!cursor;status.textContent='검색 중…';
      try {
        const result=await app.api(app.path('search',{q:value,...cursor}));
        if(!modal.current()||job!==generation)return;
        for(const row of result.messages) {
          if(seen.has(row.id))continue;
          seen.add(row.id);
          const item=app.resultButton(row);
          if(row.matched_file) {
            const match=row.matched_file;
            item.append(element('span','result-meta','첨부 · '+match.name));
            if(match.excerpt)item.append(element('span','result-body',match.excerpt.replace(/\s+/gu,' ').trim()));
          }
          hits.append(item);
        }
        next=result.next||null;more.hidden=!next;more.textContent='결과 더 보기';
        status.textContent=seen.size ? seen.size+'개 표시'+(next?' · 더 많은 결과가 있습니다.':'') : '일치하는 메시지가 없습니다.';
      } catch(err) {
        if(!modal.current()||job!==generation||app.authError?.(err))return;
        status.textContent=err.message;next=cursor;more.hidden=false;more.textContent='다시 시도';
      } finally {if(job===generation)more.disabled=false;}
    }
    function draw() {
      const job=++generation,value=query.value.trim(),words=tokens(value).map(w=>w.toLowerCase());
      for(const {check,flag} of picks)check.checked=words.includes(flag)||(flag==='has:pin'&&words.includes('is:pinned'));
      clearTimeout(timer);seen=new Set();next=null;hits.replaceChildren();more.hidden=true;more.disabled=false;status.textContent='';
      const rooms=app.channels.filter(c=>c.name.toLocaleLowerCase().includes(value.toLocaleLowerCase())).slice(0,8);
      channelList.replaceChildren(...rooms.map(c=>button((c.kind==='direct'?'':'# ')+c.name,'picker-item',()=>app.select(c))));
      if(value){status.textContent='검색 중…';timer=setTimeout(()=>load(job,value,null),220);}
    }
    query.addEventListener('input',draw);draw();query.focus();
  }
  window.MessengerAdvancedSearch=Object.freeze({open});
})();
