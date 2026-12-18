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

    function pressTab(field, text, backwards=false) {
      const offset=field.plainText.indexOf(text);
      check(offset>=0,'Cannot find outline text '+text);
      field.focus();
      field.setSelectionRange(offset+text.length,offset+text.length);
      const event=new KeyboardEvent('keydown',{key:'Tab',shiftKey:backwards,bubbles:true,cancelable:true});
      field.dispatchEvent(event);
      return event.defaultPrevented;
    }
    draft.value=[
      '1. Section','2. Detail','3. Example','','- Topic','- Child','- Leaf','',
      '2. Next section','An explanatory paragraph','1) Manually typed','2) Next sibling',
      '```','1. Literal in a fence','```'
    ].join('\n');
    draft.focus();
    select(draft,'1. Section'); shortcut(draft,'b');
    select(draft,'Detail'); shortcut(draft,'i');
    check(pressTab(draft,'Detail') && pressTab(draft,'Example') && pressTab(draft,'Example'),
      'Tab did not indent the numbered items');
    check(pressTab(draft,'Example',true) && /^ +2\) Example$/m.test(draft.plainText),
      'Shift+Tab did not restore the next sibling number');
    pressTab(draft,'Example');
    check(!pressTab(draft,'Example') && !pressTab(draft,'Next section',true),
      'Tab trapped focus at an outline boundary');
    check(pressTab(draft,'Child') && pressTab(draft,'Leaf') && pressTab(draft,'Leaf'),
      'Tab did not indent the bullet items');
    check(!pressTab(draft,'An explanatory paragraph') && !pressTab(draft,'Literal in a fence'),
      'Tab was consumed outside an outline');
    check(/^ +1\) Detail$/m.test(draft.plainText) && /^ +\(1\) Example$/m.test(draft.plainText) &&
      /^ +○ Child$/m.test(draft.plainText) && /^ +· Leaf$/m.test(draft.plainText),
      'The editor lost the selected numbering or bullet depth');
    const beforeGap=draft.value, plain=draft.plainText, parentEnd=plain.indexOf('\n');
    const expectedGap=plain.slice(0,parentEnd)+'\n'+plain.slice(parentEnd);
    // The start of an editable child includes the positions before and after its literal prefix.
    for (const [key,offset] of [['Tab',parentEnd+1],['Tab',plain.indexOf('Detail')],['Enter',parentEnd],['Tab',parentEnd]]) {
      draft.value=beforeGap;
      draft.setSelectionRange(offset,offset);
      const gap=new KeyboardEvent('keydown',{key,shiftKey:true,bubbles:true,cancelable:true});
      draft.dispatchEvent(gap);
      check(gap.defaultPrevented && draft.plainText===expectedGap && draft.selectionStart===parentEnd+1 &&
        draft.selectionEnd===parentEnd+1,'Spacing the parent and child changed the outline or misplaced the caret: '+key+' at '+offset);
      if (offset!==parentEnd) {
        type('gap text');
        check(draft.plainText===expectedGap.slice(0,parentEnd+1)+'gap text'+expectedGap.slice(parentEnd+1),
          'Typing on the new blank line changed an adjacent list item');
      }
    }
    channel.requestSubmit();
    const outlinePost=()=>roots[2] && byId('messages').querySelector('[data-message-id="'+roots[2].id+'"]');
    await until(()=>outlinePost()?.querySelector('.message-body pre code'),'Posted outline failed to render');
    const outline=outlinePost().querySelector('.message-body');
    function verifyLevels(names,listTag) {
      const items=names.map(name=>findRun(outline,name).parentElement.closest('li'));
      check(items.every(item=>item?.parentElement.tagName===listTag),'Missing '+listTag+' outline items');
      const lists=items.map(item=>item.parentElement);
      check(items[0].contains(lists[1]) && items[1].contains(lists[2]),'Posted lists lost their nesting');
      check(new Set(lists.map(list=>getComputedStyle(list).listStyleType)).size===3,
        'Posted list levels no longer have distinct markers');
    }
    verifyLevels(['Section','Detail','Example'],'OL');
    verifyLevels(['Topic','Child','Leaf'],'UL');
    function textTop(name) {
      const range=document.createRange();
      range.selectNodeContents(findRun(outline,name));
      return range.getBoundingClientRect().top;
    }
    const lineHeight=parseFloat(getComputedStyle(outline.querySelector('li')).lineHeight);
    check(textTop('Detail')-textTop('Section')>=1.75*lineHeight,'Posted nested list lost its visible blank line');
    const manual=findRun(outline,'Manually typed').parentElement.closest('li');
    check(manual && manual.nextElementSibling?.textContent==='Next sibling' &&
      getComputedStyle(manual.parentElement).listStyleType===
      getComputedStyle(findRun(outline,'Detail').parentElement.closest('ol')).listStyleType,
      'Manually typed parentheses after prose changed to decimal points');
    check(outline.querySelector('pre code').textContent==='1. Literal in a fence' &&
      styleOf(outline,'Detail').fontStyle==='italic' && Number(styleOf(outline,'Section').fontWeight)>=600,
      'Posting the outline changed code or rich formatting');
    outlinePost().querySelector('.message-more').click();
    const editOutline=[...document.querySelectorAll('.message-menu button')].find(button=>button.textContent===editAction.textContent);
    check(editOutline,'Cannot reopen posted outline'); editOutline.click();
    const reopened=outlinePost().querySelector('.message-edit-input[contenteditable=true]');
    check(reopened && reopened.plainText===expectedGap && pressTab(reopened,'Example',true) && /^ +2\) Example$/m.test(reopened.plainText),
      'Reopening the post lost its editable outline hierarchy');
    const afterDetail=reopened.plainText.indexOf('Detail')+'Detail'.length;
    reopened.setSelectionRange(afterDetail,afterDetail);
    const nextItem=new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true});
    reopened.dispatchEvent(nextItem); type('Another detail');
    check(nextItem.defaultPrevented && /^ +1\) Detail\n +2\) Another detail\n +3\) Example$/m.test(reopened.plainText),
      'Shift+Enter did not continue the current level and renumber its next sibling');
    reopened.closest('form').requestSubmit();
    await until(()=>roots[2].revision===1 && outlinePost()?.querySelector('.message-body')?.textContent.includes('Another detail'),
      'The edited outline failed to save');
  }
  return {roster,response,exercise};
}
