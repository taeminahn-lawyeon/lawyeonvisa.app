(() => {
  'use strict';
  const eventLabels = {
    room_created:'채널 개설',room_renamed:'채널 이름 변경',room_deleted:'채널 영구 삭제',
    room_archived:'채널 보관',room_unarchived:'채널 보관 해제',member_added:'참여자 추가',
    member_removed:'참여자 제외',member_left:'채널 나가기',member_post_enabled:'게시 권한 부여',
    member_post_disabled:'게시 권한 해제',staff_added:'팀원 등록',staff_enabled:'팀원 활성화',
    staff_disabled:'팀원 비활성화',staff_admin_changed:'관리 권한 변경',hold_applied:'사건 기록 보존 시작',
    hold_released:'사건 기록 보존 해제',held_assignee_removed:'보존 중 담당자 참여 해제',history_export_requested:'대화 기록 내보내기 요청'
  };
  const dateFormat = new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'});
  function el(tag,klass,text) {
    const n = document.createElement(tag);
    if (klass) n.className = klass;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(label,click,klass='secondary') {
    const n = el('button',klass,label); n.type='button'; n.addEventListener('click',click); return n;
  }
  async function open({api,path,beginDialog,notify,getChannel,authError}) {
    const active = getChannel();
    if (!active || active.kind === 'direct') return;
    const modal = beginDialog('기록 관리');
    const live = () => modal.current() && getChannel()?.id === active.id;
    const url = params => path('governance',{channel:active.id,...params});
    const status = el('p','field-note','기록 관리 정보를 불러오는 중…');
    status.setAttribute('role','status');
    modal.body.append(status);
    function error(e) {
      if (!live() || authError?.(e)) return;
      status.textContent = e?.message || '요청을 완료하지 못했습니다.';
    }
    let state;
    try { state = await api(url({})); } catch(e) { error(e); return; }
    if (!live()) return;
    modal.body.replaceChildren();
    const heading = el('p','channel-display-name',state.name);
    const hold = el('section','dialog-fields');
    const exportArea = el('section','dialog-fields');
    const audit = el('section','dialog-fields');
    if (state.is_case) modal.body.append(heading,hold,exportArea);
    else modal.body.append(heading);
    modal.body.append(audit,status);
    status.textContent='';
    function drawHold() {
      hold.replaceChildren(el('h3','field-label','사건 기록 보존'),
        el('p','field-note',state.held ? '보존 중입니다. 기존 메시지, 첨부파일, 문서와 할 일의 수정·삭제 및 채널 삭제가 제한됩니다.' :
          '보존을 시작하면 새 자료를 추가하면서 기존 사건 기록을 유지할 수 있습니다.'),
        el('p','field-note','이 설정은 로연 ERP와 데이터베이스의 일반 변경 작업에 적용됩니다. 데이터베이스 최고 관리자는 보존을 집행하는 트리거를 해제할 수 있습니다.'));
      const action = button(state.held ? '보존 해제' : '보존 시작',() => {
        hold.replaceChildren(el('h3','field-label',state.held ? '기록 보존 해제' : '기록 보존 시작'));
        const note = el('p','field-note',state.held ? '해제하면 기존 기록을 다시 수정하거나 삭제할 수 있습니다. 현재 채널 이름을 입력해 주세요.' :
          '이 채널의 기존 기록을 수정하거나 삭제할 수 없게 합니다. 메시지 작성과 첨부파일 추가는 계속할 수 있습니다.');
        const confirm = el('input'); confirm.type='text'; confirm.autocomplete='off'; confirm.maxLength=100;
        const field = el('label','field','현재 채널 이름'); field.append(confirm);
        const buttons = el('div','dialog-actions');
        const cancel = button('취소',drawHold);
        const save = button(state.held ? '보존 해제' : '보존 시작',async()=>{
          save.disabled = cancel.disabled = true; confirm.disabled = true;
          try {
            const result = await api(url({}),{action:'hold',held:!state.held,version:state.version,
              expectedName:state.held ? confirm.value : state.name});
            if (!live()) return;
            state=result; heading.textContent=state.name; drawHold();
            status.textContent=result.conflict ? '채널 상태가 변경됐습니다. 현재 상태를 확인해 주세요.' :
              (state.held ? '사건 기록 보존을 시작했습니다.' : '사건 기록 보존을 해제했습니다.');
            void refreshEvents();
          } catch(e) { error(e); cancel.disabled=false;confirm.disabled=false; save.disabled=state.held && confirm.value!==state.name; }
        },state.held ? 'message-delete-confirm' : 'primary');
        if (state.held) {
          save.disabled=true;
          confirm.addEventListener('input',()=>{save.disabled=confirm.value!==state.name;});
        }
        buttons.append(cancel,save);
        hold.append(note);
        if(state.held) hold.append(field);
        hold.append(buttons); (state.held ? confirm : cancel).focus();
      }); hold.append(action);
    }
    if (state.is_case) {
      drawHold();
      const download = button('대화 기록 내려받기',async()=>{
        download.disabled=true;
        try {
          const manifest = await api(url({}),{action:'export'});
          if (!live()) return;
          const messages=[];
          let after=null;
          do {
            const query={view:'export',ticket:manifest.ticket};
            if(after) query.after=after;
            const page=await api(url(query));
            if (!live()) return;
            messages.push(...page.messages); after=page.next;
            status.textContent='대화 기록 '+messages.length+'건을 준비했습니다.';
          } while(after);
          const file = new Blob([JSON.stringify({format:'lawyeon-case-history-v1',channel:{id:manifest.channel_id,name:manifest.channel_name},
            requested_at:manifest.requested_at,messages},null,2)],{type:'application/json;charset=utf-8'});
          const href=URL.createObjectURL(file);
          const link=el('a'); link.href=href;
          link.download='case-history-'+manifest.channel_id+'-'+manifest.requested_at.slice(0,10)+'.json';
          document.body.append(link);link.click();link.remove();
          setTimeout(()=>URL.revokeObjectURL(href),30000);
          notify?.('사건 대화 기록 '+messages.length+'건을 내보냈습니다.');
          void refreshEvents();
        } catch(e) {
          if(e?.status===409 && live()) status.textContent='내보내는 동안 대화가 변경되었습니다. 최신 기록으로 다시 시도해 주세요.';
          else error(e);
        } finally {download.disabled=false;}
      });
      exportArea.append(el('h3','field-label','대화 기록 내보내기'),
        el('p','field-note','이 방의 메시지, 스레드 답글, 작성 시각과 첨부파일 목록을 JSON으로 저장합니다. 첨부파일 원본은 채널에서 열 수 있습니다.'),download);
    }
    const select=el('select');
    select.append(new Option('이 채널','room'),new Option('워크스페이스','workspace'));
    const scope=el('label','field','감사 기록 범위'); scope.append(select);
    const list=el('ul','member-list');
    let next=null, generation=0;
    const more=button('이전 기록',()=>loadEvents(next));
    more.hidden=true;
    audit.append(el('h3','field-label','감사 기록'),scope,list,more);
    async function loadEvents(cursor) {
      const g=generation;
      more.disabled=true;
      try {
        const params={view:'events',scope:select.value};
        if(cursor) params.before=cursor;
        const result=await api(url(params));
        if(!live() || generation!==g) return;
        for(const event of result.events) {
          const item=el('li','picker-item');
          const main=el('strong','result-meta',eventLabels[event.event] || event.event);
          const details=[dateFormat.format(new Date(event.occurred_at)),event.actor_name || '시스템'];
          if(event.subject_name) details.push(event.subject_name);
          if(select.value==='workspace' && event.channel_id) details.push(event.channel_name || '삭제된 채널');
          item.append(main,el('span','result-body',details.join(' · ')));list.append(item);
        }
        if(!cursor && !result.events.length) list.append(el('li','field-note','등록된 감사 기록이 없습니다.'));
        next=result.next;more.hidden=!next;
      } catch(e) {error(e);} finally {if(generation===g) more.disabled=false;}
    }
    async function refreshEvents() {generation++;next=null;more.hidden=true;list.replaceChildren();await loadEvents(null);}
    select.addEventListener('change',refreshEvents);
    void refreshEvents();
  }
  window.MessengerGovernance = Object.freeze({open});
})();
