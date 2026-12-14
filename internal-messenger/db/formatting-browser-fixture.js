// Exercise the production composer and message renderer against an isolated conversation.
function formattingBrowserFixture(room, root) {
  const roots = [root], replies = [];
  const roster = {channels:[room], capabilities:{messageActions:true}};
  function response(route, params, options) {
    if (route==='message-action' && options.method==='POST' && params.get('channel')===room.id) {
      const edit=JSON.parse(options.body), message=roots.find(row=>row.id===edit.messageId && row.is_own);
      if (!message || edit.action!=='edit' || edit.revision!==message.revision) return Response.json({}, {status:409});
      message.body=edit.body; message.revision++;
      return Response.json({ok:true});
    }
    if (route !== 'messages' || params.get('channel') !== room.id) return;
    const parent = params.get('parent');
    if (parent && parent !== root.id) return Response.json({}, {status:404});
    const messages = parent ? replies : roots;
    if (options.method === 'POST') {
      const id = crypto.randomUUID();
      messages.push({...root, id, parent_id:parent, is_own:true, revision:0, replies:0, created_at:new Date().toISOString(),
        body:JSON.parse(options.body).body});
      return Response.json({id});
    }
    return Response.json({root:parent ? root : null, messages});
  }
  async function exercise({until,check,byId}) {
    function shortcut(editor,key,mac=false) {
      editor.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:!mac,metaKey:mac,bubbles:true,cancelable:true}));
    }
    function type(text) {
      check(document.execCommand('insertText',false,text),'Browser could not type into the editor');
    }
    function findRun(container,text) {
      const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT);
      let run;
      while ((run=walker.nextNode())) if (run.data.includes(text)) return run;
      throw Error('Missing text run '+text);
    }
    function select(container,text) {
      const run=findRun(container,text), start=run.data.indexOf(text), range=document.createRange();
      range.setStart(run,start); range.setEnd(run,start+text.length);
      window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
    }
    function styleOf(container,text) { return getComputedStyle(findRun(container,text).parentElement); }
    function underlined(container,text) {
      for(let el=findRun(container,text).parentElement;el && container.contains(el);el=el.parentElement) {
        if(getComputedStyle(el).textDecorationLine.includes('underline'))return true;
      }
      return false;
    }
    const channel=byId('channel-form'), reply=byId('reply-form');
    const editor = reply.querySelector('[contenteditable=true]');
    check(editor && editor.getClientRects().length,'Thread composer is missing');
    editor.focus();
    shortcut(editor,'b'); type('답글'); shortcut(editor,'b'); type(' 확인');
    check(editor.innerText==='답글 확인' && Number(styleOf(editor,'답글').fontWeight)>=600 &&
      Number(styleOf(editor,'확인').fontWeight)<600,'Bold typing or switching back to plain text failed');
    select(editor,'확인'); shortcut(editor,'i',true); shortcut(editor,'u');
    check(editor.innerText==='답글 확인' && styleOf(editor,'확인').fontStyle==='italic' && underlined(editor,'확인'),
      'Selected text did not receive italic and underline in the composer');
    const saved=reply.elements.body.value;
    reply.elements.body.value=''; reply.elements.body.value=saved;
    check(editor.innerText==='답글 확인' && Number(styleOf(editor,'답글').fontWeight)>=600 &&
      styleOf(editor,'확인').fontStyle==='italic' && underlined(editor,'확인'),'Draft restore lost rich formatting');
    editor.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));
    check(!replies.length && reply.elements.body.value===saved,'Korean composition unexpectedly submitted the reply');
    reply.requestSubmit();
    await until(()=>replies.length===1 && byId('replies').querySelector('[data-message-id="'+replies[0].id+'"] .message-body strong'),
      'Saved bold thread reply failed to render');
    const body=byId('replies').querySelector('[data-message-id="'+replies[0].id+'"] .message-body');
    check(body.textContent==='답글 확인' && Number(styleOf(body,'답글').fontWeight)>=600 &&
      styleOf(body,'확인').fontStyle==='italic' && underlined(body,'확인'),'Posted reply changed text or formatting');
    byId('thread-close').click();
    const draft=channel.querySelector('[contenteditable=true]');
    draft.focus(); type('채널 공지'); select(draft,'공지'); shortcut(draft,'b');
    check(draft.innerText==='채널 공지' && Number(styleOf(draft,'공지').fontWeight)>=600,
      'Ctrl+B changed visible text instead of styling the selection');
    channel.requestSubmit();
    await until(()=>roots.length===2 && byId('messages').querySelector('[data-message-id="'+roots[1].id+'"] .message-body strong'),
      'Saved channel post failed to render bold text');
    check(!channel.elements.body.value && !reply.elements.body.value,'Successful send did not clear both editors');
    const posted=()=>byId('messages').querySelector('[data-message-id="'+roots[1].id+'"]');
    posted().querySelector('.message-more').click();
    const editAction=[...document.querySelectorAll('.message-menu button')].find(button=>button.textContent.includes('메시지 수정'));
    check(editAction,'Message edit action is unavailable'); editAction.click();
    const edit=posted().querySelector('.message-edit-input[contenteditable=true]');
    check(edit && edit.innerText==='채널 공지' && Number(styleOf(edit,'공지').fontWeight)>=600,
      'Edit did not reopen the existing styled message as visible formatted text');
    select(edit,'채널'); shortcut(edit,'u');
    edit.closest('form').requestSubmit();
    await until(()=>roots[1].revision===1 && !posted()?.querySelector('.message-inline-editor') &&
      posted()?.querySelector('.message-body u'),'Edit did not persist formatting');
  }
  return {roster,response,exercise};
}
