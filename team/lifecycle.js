(() => {
  'use strict';
  const labels = {
    archive: ['채널 보관','이 채널의 대화와 파일을 계속 열람할 수 있습니다. 보관을 해제할 때까지 메시지와 답글을 작성할 수 없습니다.'],
    unarchive: ['보관 해제','참여자가 이 채널에서 다시 대화하고 업무를 수정할 수 있습니다.'],
    remove: ['참여자 제외','선택한 참여자는 이 채널의 메시지와 파일에 접근할 수 없게 됩니다.'],
    leave: ['채널 나가기','이 채널의 메시지와 파일에 접근할 수 없게 됩니다. 다시 참여하려면 초대가 필요합니다.']
  };
  function el(tag, klass, text) {
    const node = document.createElement(tag);
    if (klass) node.className = klass;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(label, klass, click) {
    const node = el('button', klass, label);
    node.type = 'button';
    node.addEventListener('click', click);
    return node;
  }

  // request() reads the latest state; request(payload) performs a mutation.
  async function mount(container, {channel,staffId,request,onChanged,selfOnly=false,action:requested,onBack,isCurrent = () => true}) {
    if (!channel || channel.kind !== 'case' || channel.sidebar_group === 'case_root') return;
    const section = el('section','dialog-fields channel-lifecycle');
    const options = el('div','dialog-actions');
    const prompt = el('div','dialog-fields');
    const alert = el('p','dialog-error');
    alert.setAttribute('role','alert');
    const live = () => section.isConnected && isCurrent();
    const title = el('h3','field-label','채널 관리');
    section.append(title,options,prompt,alert);
    container.append(section);
    const removable = (channel.members || []).filter(m => m.id !== staffId && m.id !== '626f7400-0000-4000-8000-000000000001');
    let state, busy = false;

    function reset() {
      options.hidden = false;
      prompt.replaceChildren();
      alert.textContent = '';
    }
    function draw() {
      reset();
      options.replaceChildren();
      const controls = [];
      if (!selfOnly && requested) {
        title.hidden = true;
        if ((requested === 'archive' && state.can_archive) || (requested === 'unarchive' && state.can_unarchive)) {
          confirm(requested);
        } else {
          options.append(el('p','field-note','이 채널에서는 현재 해당 작업을 할 수 없습니다.'),
            button('채널 관리로 돌아가기','secondary',onBack));
        }
        return;
      }
      if (!selfOnly && state.can_remove_members && removable.length) controls.push('remove');
      if (selfOnly && state.can_leave) controls.push('leave');
      title.textContent = controls.every(action => action === 'leave') ? '채널 참여' : '채널 관리';
      for (const action of controls) options.append(button(labels[action][0],'secondary',() => confirm(action)));
      section.hidden = selfOnly && !controls.length;
      if (!selfOnly && !controls.length) {
        title.textContent = '참여자 관리';
        options.append(el('p','field-note','현재 이 채널에서 변경할 수 있는 항목이 없습니다.'));
      }
    }
    function confirm(action) {
      if (busy) return;
      reset();
      options.hidden = true;
      let people;
      if (action === 'remove') {
        people = el('select');
        people.required = true;
        const empty = new Option('참여자 선택','',true,true);
        empty.disabled = true;
        people.append(empty);
        for (const person of removable) people.append(new Option(person.name,person.id));
        const label = el('label','field', '제외할 참여자');
        label.append(people);
        prompt.append(label);
      }
      const note = el('p','field-note',action === 'leave' && state.can_remove_members ?
        '관리자가 나가면 이 채널의 메시지와 파일에 접근할 수 없습니다. 남은 참여자는 관리자를 다시 초대할 권한이 없습니다.' :
        labels[action][1]);
      const buttons = el('div','dialog-actions');
      const cancel = button('취소','secondary',() => {
        if (busy) return;
        if (requested) { onBack(); return; }
        reset();
        [...options.children].find(node => node.textContent === labels[action][0])?.focus();
      });
      const submit = button(labels[action][0],action === 'remove' || action === 'leave' ? 'message-delete-confirm' : 'primary',async () => {
        if (busy || !live() || (people && !people.value)) return;
        busy = submit.disabled = cancel.disabled = true;
        if (people) people.disabled = true;
        alert.textContent = '';
        let committed = false;
        try {
          const data = {action,version:state.version};
          if (people) data.member = people.value;
          const result = await request(data);
          if (!live()) return;
          if (result.conflict) {
            state = result; busy = false; draw();
            alert.textContent = '다른 구성원이 채널 상태를 변경했습니다. 다시 확인해 주세요.';
            return;
          }
          committed = true;
          if (requested) prompt.replaceChildren();
          else if (!result.left) { state = result; draw(); }
          else section.hidden = true;
          await onChanged?.(result, action);
        } catch (error) {
          if (live()) alert.textContent = committed ? '변경을 저장했습니다. 채널을 다시 열어 최신 상태를 확인해 주세요.' :
            (error?.message || '변경하지 못했습니다. 다시 시도해 주세요.');
        } finally {
          busy = false; submit.disabled = Boolean(people && !people.value); cancel.disabled = false;
          if (people) people.disabled = false;
        }
      });
      if (people) {
        submit.disabled = true;
        people.addEventListener('change', () => { submit.disabled = !people.value; });
      }
      buttons.append(cancel,submit);
      prompt.append(note,buttons);
      (people || cancel).focus();
    }
    try {
      state = await request();
      if (live()) draw();
    } catch (error) {
      if (!live()) return;
      if (error?.status === 404 && selfOnly) section.remove();
      else {
        options.replaceChildren();
        alert.textContent = error?.message || '채널 관리 정보를 불러오지 못했습니다.';
      }
    }
  }
  window.MessengerLifecycle = Object.freeze({mount});
})();
