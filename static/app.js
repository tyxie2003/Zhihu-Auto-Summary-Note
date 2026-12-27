/* Local dashboard. No API credentials are ever embedded in the browser script. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const statusNames = {pending:'待整理',queued:'排队中',summarizing:'正在整理',done:'已整理',incomplete:'待补全文',error:'生成失败',existing:'原文档已有'};
  let state = {notes:[],settings:{},stats:{}};
  let firstLoad = true, editingId = null, toastTimer, lastNotesSignature = '', inFlight = false;
  let stateEpoch = 0, deletingId = null;
  let editorReturnFocus=null,sourceReturnFocus=null;
  const tokenFromUrl = new URLSearchParams(location.hash.slice(1)).get('token');
  if (tokenFromUrl) {
    localStorage.setItem('zn_dashboard_token', tokenFromUrl);
    history.replaceState(null,'',location.pathname + location.search);
  }
  const token = localStorage.getItem('zn_dashboard_token') || '';
  const savedDensity=localStorage.getItem('zn_reading_density');
  document.body.dataset.density=savedDensity==='comfortable'?'comfortable':'compact';
  $('reading-density').value=document.body.dataset.density;
  function toast(message) { $('toast').textContent=message; $('toast').classList.remove('hidden'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('toast').classList.add('hidden'),5200); }
  function node(tag, className, text) { const el=document.createElement(tag); if(className)el.className=className; if(text!=null)el.textContent=text; return el; }
  function compactParagraphs(text) { return String(text).replace(/\r\n?/g,'\n').replace(/\n(?:[ \t\u00a0\u3000]*\n)+/g,'\n'); }
  async function request(path, body) {
    const headers = {'X-ZN-Token':token};
    if (body !== undefined) headers['Content-Type']='application/json';
    const serialized=body===undefined?undefined:JSON.stringify(body);
    if(serialized!==undefined&&new Blob([serialized]).size>8*1024*1024)throw new Error('这批素材编码后超过 8 MB，请分成更小的文件导入。');
    const response = await fetch(path,{method:body===undefined?'GET':'POST',headers,body:serialized,cache:'no-store'});
    if (!response.ok) {
      const info=await response.json().catch(()=>({}));
      const error=new Error(info.error || info.message || `请求失败 (${response.status})`); error.status=response.status; throw error;
    }
    return response;
  }
  async function api(path, body) { return (await request(path,body)).json(); }
  function tab(name) {
    closeMenus();
    document.querySelectorAll('.view').forEach(el=>el.classList.toggle('hidden',el.id!==`view-${name}`));
    document.querySelectorAll('[data-tab]').forEach(el=>{const active=el.dataset.tab===name;el.classList.toggle('active',active);if(active)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
  }
  function connection(ok,message) { $('connection').className=`connection ${ok?'ok':'error'}`;$('connection-text').textContent=message;$('connection').title=message; }
  function refreshSettings() {
    const s=state.settings;
    $('base-url').value=s.base_url||'https://api.openai.com/v1'; $('model').value=s.model||'';
    $('style-rules').value=s.style_rules||s.default_style_rules||'';
    $('remember-key').checked=!!s.remember_key; $('auto-summarize').checked=!!s.auto_summarize;
    $('key-state').textContent=s.has_api_key?'已设置':'尚未设置';
    $('api-key').placeholder=s.has_api_key?'留空保留现有 Key':'只在你自己的电脑上填写';
  }
  function applyState(nextState, force=false) {
    state=nextState;
    connection(true,'本机已连接'); $('auth-notice').classList.add('hidden');
    $('total-count').textContent=state.stats.total??state.notes.length;
    for (const kind of ['done','pending','incomplete','existing']) $('stat-'+kind).textContent=state.stats[kind]||0;
    const autoReady=!!(state.settings.auto_summarize&&state.settings.has_api_key&&state.settings.model);
    $('ai-notice').textContent=autoReady?'自动整理：开':'自动整理：关';
    $('ai-notice').classList.toggle('enabled',autoReady);
    const pendingCount=state.notes.filter(n=>n.complete&&['pending','error'].includes(n.status)).length;
    $('summarize-all').disabled=!pendingCount;
    $('summarize-all').classList.toggle('hidden',!pendingCount);
    $('summarize-all').textContent=`整理待处理 (${pendingCount})`;
    $('export-md').disabled=!state.notes.some(n=>n.status==='done');
    $('export-json').disabled=!state.notes.length;
    $('export-chat').disabled=!state.notes.some(n=>!['done','existing'].includes(n.status));
    if(firstLoad){refreshSettings();firstLoad=false;}
    const signature=JSON.stringify(state.notes);
    const readingDetails=$('notes-list').querySelector('.dropdown[open]')||$('edit-dialog').open||$('source-dialog').open;
    if(force||(signature!==lastNotesSignature&&!readingDetails)){renderNotes();lastNotesSignature=signature;}
  }
  async function refresh() {
    if (inFlight) return;
    inFlight=true;
    const epoch=stateEpoch;
    try {
      const nextState=await api('/api/state');
      if(epoch===stateEpoch)applyState(nextState);
    } catch(error) {
      if(epoch!==stateEpoch)return;
      connection(false,error.status===401||error.status===403?'请从启动窗口打开':'本地服务尚未连接');
      if([401,403].includes(error.status))$('auth-notice').classList.remove('hidden');
    } finally { inFlight=false; }
  }
  function renderNotes() {
    const term=$('search').value.trim().toLowerCase(),filter=$('filter').value;
    const notes=state.notes.filter(n=>{
      const statusMatch=filter==='all'||n.status===filter||(filter==='pending'&&['queued','summarizing'].includes(n.status));
      return statusMatch&&(!term||[n.title,n.summary_title,n.summary,n.author,n.text,n.thought].join(' ').toLowerCase().includes(term));
    }).sort((a,b)=>(b.captured_date||'').localeCompare(a.captured_date||''));
    $('notes-list').replaceChildren();
    $('empty').classList.toggle('hidden',state.notes.length>0);
    $('reading-hint').classList.toggle('hidden',state.notes.length===0);
    if(state.notes.length&&!notes.length){const empty=node('div','empty');empty.append(node('h2',null,'没有符合条件的笔记'),node('p',null,'试试别的关键词，或者切回全部状态。'));$('notes-list').append(empty);}
    let group=null,lastDate=null;
    for(const n of notes){
      const date=n.captured_date||'未标注日期';
      if(date!==lastDate){
        group=node('section','date-group');group.setAttribute('aria-label',date+'的笔记');
        const heading=node('h2','date-heading',date);group.append(heading);$('notes-list').append(group);lastDate=date;
      }
      const card=node('article','note');card.dataset.noteId=n.id;
      const title=n.summary_title||n.title||'一条新的阅读笔记';
      const paragraph=node('p','note-copy');
      const link=node('a','note-title',title);
      setSourceLink(link,n.url);link.setAttribute('aria-label','打开知乎原文：'+title);
      paragraph.append(link);
      if(n.status!=='done')paragraph.append(node('span','badge '+n.status,statusNames[n.status]||n.status));
      paragraph.append(document.createTextNode('：'));
      let body=n.summary;
      if(!body){body=n.status==='incomplete'?'请展开全文后重新采集。':n.status==='existing'?'旧文档已记录，已跳过。':n.status==='summarizing'?'正在整理…':n.status==='queued'?'已排队。':n.status==='error'?(n.error||'生成失败，正文已保留，可重试。'):'正文已保存，等待整理。';}
      paragraph.append(node('span','note-body'+(!n.summary?' pending':''),compactParagraphs(body)));
      card.append(paragraph);
      if(n.thought)card.append(node('div','note-thought','我的思考：'+compactParagraphs(n.thought)));
      const rail=node('div','note-tools');
      if(n.error||(n.warnings||[]).length){
        card.classList.add('has-alert');
        const flag=node('button','note-alert','!');flag.type='button';
        flag.title=[n.error,...(n.warnings||[])].filter(Boolean).join('\n');
        flag.setAttribute('aria-label','查看这条笔记的采集提示或错误');
        flag.addEventListener('click',()=>openSource(n,flag));rail.append(flag);
      }
      const menu=node('details','dropdown note-menu'),trigger=node('summary',null,'⋯');
      trigger.setAttribute('aria-label','笔记操作：'+title);trigger.title='编辑、删除、查看正文';
      const actions=node('div','menu-panel');
      actions.append(node('p','menu-meta',(n.author||'作者未识别')+' · '+(statusNames[n.status]||n.status)));
      if(n.complete&&['pending','error'].includes(n.status)){const generate=node('button',null,n.status==='error'?'重试整理':'生成笔记');generate.addEventListener('click',()=>summarize(n.id,generate));actions.append(generate);}
      if(!['summarizing','queued','existing'].includes(n.status)){const edit=node('button',null,n.summary?'编辑笔记 / 我的思考':'手动写笔记');edit.addEventListener('click',()=>openEditor(n,trigger));actions.append(edit);}
      const source=node('button',null,'查看采集正文');source.addEventListener('click',()=>openSource(n,trigger));actions.append(source);
      const original=node('a',null,'打开知乎原文 ↗');setSourceLink(original,n.url);actions.append(original);
      const remove=node('button','danger delete-note','删除笔记');remove.type='button';remove.disabled=deletingId!==null;
      remove.addEventListener('click',()=>deleteNote(n,trigger));actions.append(remove);
      menu.append(trigger,actions);wireMenu(menu);rail.append(menu);card.append(rail);group.append(card);
    }
  }
  function setSourceLink(link,value){
    link.removeAttribute('href');
    try{const url=new URL(value);if(url.protocol==='https:'&&['www.zhihu.com','zhuanlan.zhihu.com'].includes(url.hostname))link.href=url.href;}catch(_){}
    link.target='_blank';link.rel='noopener noreferrer';
  }
  function closeMenus(except=null,focus=false){
    document.querySelectorAll('.dropdown[open]').forEach(menu=>{if(menu!==except){menu.open=false;if(focus)menu.querySelector('summary').focus();}});
  }
  function wireMenu(menu){
    menu.addEventListener('toggle',()=>{const row=menu.closest('.note');if(row)row.classList.toggle('menu-open',menu.open);if(!menu.open)return;closeMenus(menu);menu.classList.remove('opens-up');const box=menu.getBoundingClientRect(),panel=menu.querySelector('.menu-panel');menu.classList.toggle('opens-up',box.bottom+panel.offsetHeight>window.innerHeight-12&&box.top>panel.offsetHeight+12);});
  }
  function openSource(n,returnFocus=document.activeElement){
    if(deletingId===n.id){toast('正在删除这条笔记。');return;}
    sourceReturnFocus=returnFocus;closeMenus();$('source-title').textContent=n.title||n.summary_title||'采集正文';
    $('source-meta').textContent=[n.captured_date,n.author||'作者未识别',statusNames[n.status],`${(n.text||'').length.toLocaleString()} 字符`].filter(Boolean).join(' · ');
    $('source-warnings').replaceChildren();
    for(const message of [n.error,...(n.warnings||[])].filter(Boolean))$('source-warnings').append(node('p','warning',message));
    $('source-content').textContent=n.text||'未提取到正文。';setSourceLink($('source-link'),n.url);$('source-dialog').showModal();
  }
  async function summarize(id,button) {
    if(!state.settings.has_api_key||!state.settings.model){tab('settings');toast('请先在本机填写 API Key 和模型名称。');return;}
    button.disabled=true;
    try{const result=await api('/api/summarize',id?{id}:{all:true});toast(result.message||'已加入整理队列。');await refresh();}catch(error){toast(error.message);}finally{button.disabled=false;}
  }
  async function deleteNote(n,returnFocus){
    if(deletingId!==null){toast('正在删除，请稍候。');return;}
    closeMenus();
    const title=n.summary_title||n.title||'这条笔记';
    if(!window.confirm(`删除“${title}”？\n采集正文、摘要和我的思考会一起删除，无法撤销。`)){returnFocus.focus();return;}
    deletingId=n.id;
    document.querySelectorAll('.delete-note').forEach(button=>{button.disabled=true;});
    try{
      const result=await api('/api/note/delete',{id:n.id});
      stateEpoch++;
      applyState(result.state,true);
      if(!$('edit-dialog').open&&!$('source-dialog').open)$('search').focus();
      toast('笔记已删除。');
    }catch(error){
      toast(error.message);
      if(returnFocus.isConnected&&!$('edit-dialog').open&&!$('source-dialog').open)returnFocus.focus();
    }finally{
      deletingId=null;
      document.querySelectorAll('.delete-note').forEach(button=>{button.disabled=false;});
    }
  }
  function openEditor(n,returnFocus=document.activeElement){if(deletingId===n.id){toast('正在删除这条笔记。');return;}editorReturnFocus=returnFocus;closeMenus();editingId=n.id;$('edit-title').value=n.summary_title||n.title||'';$('edit-summary').value=n.summary||'';$('edit-thought').value=n.thought||'';$('edit-dialog').showModal();}
  async function download(path,filename){try{const response=await request(path);const blob=await response.blob();const url=URL.createObjectURL(blob);const a=node('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}catch(error){toast(error.message);}}
  document.querySelectorAll('[data-tab]').forEach(el=>el.addEventListener('click',()=>tab(el.dataset.tab)));
  $('go-setup').addEventListener('click',()=>tab('setup'));$('setup-to-settings').addEventListener('click',()=>tab('settings'));
  $('search').addEventListener('input',renderNotes);$('filter').addEventListener('change',renderNotes);
  $('ai-notice').addEventListener('click',()=>tab('settings'));
  $('reading-density').addEventListener('change',()=>{document.body.dataset.density=$('reading-density').value;localStorage.setItem('zn_reading_density',$('reading-density').value);});
  wireMenu($('library-menu'));
  document.addEventListener('click',event=>{if(!event.target.closest('.dropdown')||event.target.closest('.menu-panel button,.menu-panel a'))closeMenus();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('edit-dialog').open&&!$('source-dialog').open)closeMenus(null,true);});
  window.addEventListener('resize',()=>closeMenus());
  $('summarize-all').addEventListener('click',event=>summarize(null,event.currentTarget));
  $('download-script').addEventListener('click',()=>download('/api/userscript','zhihu-notes.user.js'));
  $('export-md').addEventListener('click',()=>download('/api/export?format=markdown','zhihu-notes.md'));
  $('export-chat').addEventListener('click',()=>download('/api/export?format=chat','zhihu-to-chatgpt.md'));
  $('export-json').addEventListener('click',()=>download('/api/export?format=json','zhihu-sources.json'));
  $('settings-form').addEventListener('submit',async event=>{
    event.preventDefault();$('save-settings').disabled=true;$('settings-message').textContent='正在保存…';
    try{const result=await api('/api/settings',{base_url:$('base-url').value.trim(),model:$('model').value.trim(),api_key:$('api-key').value.trim(),style_rules:$('style-rules').value.trim(),remember_key:$('remember-key').checked,auto_summarize:$('auto-summarize').checked});$('api-key').value='';state.settings=result.settings;refreshSettings();await refresh();$('settings-message').textContent='设置和整理风格已保存。';toast('设置和整理风格已保存。');}catch(error){$('settings-message').textContent=error.message;}finally{$('save-settings').disabled=false;}
  });
  $('reset-style').addEventListener('click',()=>{if(!state.settings.default_style_rules){toast('请先连接本地笔记本。');return;}$('style-rules').value=state.settings.default_style_rules;toast('已填入 streamline 默认规则，点击“保存设置”生效。');});
  $('import-style').addEventListener('click',()=>$('style-file').click());
  $('style-file').addEventListener('change',async event=>{const file=event.target.files[0];if(!file)return;try{if(file.size>120000)throw new Error('风格文件过大，请只保留需要的整理规则。');let text=(await file.text()).replace(/^\uFEFF/,'');text=text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,'').trim();if(!text)throw new Error('文件里没有找到风格规则。');if(text.length>20000)throw new Error('整理风格最多 20000 字符，请删掉无关内容。');$('style-rules').value=text;toast('已导入规则，请检查并点击“保存设置”。');}catch(error){toast(error.message);}finally{event.target.value='';}});
  $('clear-key').addEventListener('click',async()=>{try{const result=await api('/api/settings',{clear_key:true,auto_summarize:false});$('api-key').value='';state.settings=result.settings;refreshSettings();await refresh();toast('已清除保存的 Key，并关闭自动整理。');}catch(error){toast(error.message);}});
  for(const id of ['close-dialog','cancel-edit'])$(id).addEventListener('click',()=>$('edit-dialog').close());
  for(const id of ['close-source','source-done'])$(id).addEventListener('click',()=>$('source-dialog').close());
  $('edit-dialog').addEventListener('close',()=>{(editorReturnFocus?.isConnected?editorReturnFocus:$('search')).focus();});
  $('source-dialog').addEventListener('close',()=>{(sourceReturnFocus?.isConnected?sourceReturnFocus:$('search')).focus();});
  $('edit-form').addEventListener('submit',async event=>{event.preventDefault();try{await api('/api/note',{id:editingId,summary_title:$('edit-title').value.trim(),summary:$('edit-summary').value.trim(),thought:$('edit-thought').value.trim()});$('edit-dialog').close();await refresh();toast('笔记已保存。');}catch(error){toast(error.message);}});
  $('import-existing').addEventListener('click',()=>$('existing-file').click());$('import-json').addEventListener('click',()=>$('json-file').click());
  $('existing-file').addEventListener('change',async event=>{const file=event.target.files[0];if(!file)return;try{if(file.size>8*1024*1024)throw new Error('请使用 8 MB 以内的笔记文件。');const result=await api('/api/existing',{markdown:await file.text()});toast(result.message||'已导入旧笔记链接，后续采集会自动去重。');await refresh();}catch(error){toast(error.message);}finally{event.target.value='';}});
  $('json-file').addEventListener('change',async event=>{const file=event.target.files[0];if(!file)return;try{if(file.size>8*1024*1024)throw new Error('请分批导入，每个文件不超过 8 MB。');const data=JSON.parse(await file.text());const items=Array.isArray(data)?data:data.items;if(!Array.isArray(items))throw new Error('这个文件没有找到 items 素材列表。');const result=await api('/api/import',{items});toast(result.message||`已导入 ${items.length} 条素材。`);await refresh();}catch(error){toast(error.message);}finally{event.target.value='';}});
  refresh();setInterval(()=>{if(!document.hidden)refresh();},3000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
})();
