const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names = {synthetic_meeting_to_task:'Meeting → Task', seadialogues:'SEADialogues · Tiếng Việt', qmsum:'QMSum · English'};
const descriptions = {non:'Chưa cần gọi assistant tại điểm này.', fast:'Cần xử lý; yêu cầu rõ hoặc chỉ cần diễn giải đơn giản.', deep:'Cần xử lý sâu các tham chiếu, ngoại lệ hoặc thay đổi liên quan.'};
const S = {catalog:null, items:[], total:0, source:'', status:'all', q:'', detail:null, turn:0, start:0, end:0, pending:null, busy:false, showFuture:false};
$('actor').value = localStorage.getItem('context-annotator') || 'Người gán nhãn';
$('actor').addEventListener('change', () => localStorage.setItem('context-annotator', $('actor').value.trim()));

function notify(text, error=false) { const node=$('toast'); node.textContent=text; node.classList.toggle('error',error); node.hidden=false; clearTimeout(notify.timer); notify.timer=setTimeout(()=>node.hidden=true,6000); }
async function api(path, options={}) { const response=await fetch(path,{headers:{'Content-Type':'application/json'},...options}); let data; try { data=await response.json(); } catch { throw new Error('Không đọc được phản hồi từ server.'); } if(!response.ok) throw new Error(typeof data.detail==='string'?data.detail:'Yêu cầu không hợp lệ.'); return data; }
function currentTurn() { return S.detail?.conversation.turns[S.turn]; }
function currentAnnotation() { const turn=currentTurn(); return turn && S.detail.annotations.find(a=>a.turn_id===turn.id && a.end===S.end); }
function anchor() { return {turn_id:currentTurn().id,start:S.start,end:S.end,expected_revision:currentAnnotation()?.revision || 0}; }
function sourceBadge(origin) { return `<span class="source-badge ${origin || ''}">${origin==='human'?'● Người':origin==='ai'?'✦ AI':'○ Chưa gán'}</span>`; }

async function catalog() {
  S.catalog=await api('/api/catalog');
  $('total-count').textContent=S.catalog.conversations.toLocaleString('vi-VN');
  $('human-count').textContent=S.catalog.human.toLocaleString('vi-VN'); $('ai-count').textContent=S.catalog.ai.toLocaleString('vi-VN');
  $('source').innerHTML='<option value="">Tất cả nguồn</option>'+S.catalog.sources.map(x=>`<option value="${esc(x.source)}">${esc(names[x.source]||x.source)} (${x.conversations})</option>`).join('');
  $('source').value=S.source;
}
async function listing(reset=true) {
  const offset=reset?0:S.items.length;
  const params=new URLSearchParams({source:S.source,q:S.q,status:S.status,offset,limit:60});
  const data=await api('/api/conversations?'+params);
  S.items=reset?data.items:[...S.items,...data.items]; S.total=data.total; renderList();
}
function renderList() {
  $('list-total').textContent=`${S.items.length} / ${S.total}`;
  $('conversation-list').innerHTML=S.items.map(item=>`<button class="conversation-item ${S.detail?.conversation.id===item.id?'selected':''}" data-conv="${esc(item.id)}"><span class="item-title">${esc(item.title)}</span><span class="item-meta"><span>${item.turns} lượt · ${esc(item.language)}</span><span class="item-counts">${item.human?`<span class="h">● ${item.human}</span>`:''}${item.ai?`<span class="a">✦ ${item.ai}</span>`:''}${!item.labeled?'Chưa gán':''}</span></span><span class="item-meta item-source">${esc(item.source==='synthetic_meeting_to_task'?'MEETING → TASK':item.source)} · ${esc(item.split)} · ${esc(item.source_id.split(':').pop().slice(-12))}</span></button>`).join('') || '<div class="inspector-empty">Không có hội thoại phù hợp.</div>';
  $('load-more').hidden=S.items.length>=S.total;
  $('conversation-list').querySelectorAll('[data-conv]').forEach(node=>node.onclick=()=>loadConversation(node.dataset.conv).catch(error=>notify(error.message,true)));
}
async function loadConversation(id, keep=false) {
  const top=$('transcript').scrollTop;
  S.detail=await api('/api/conversations/'+id);
  if(!keep){ S.turn=0; S.start=0; S.end=Array.from(currentTurn().text).length; S.showFuture=false; $('show-future').checked=false; }
  S.turn=Math.min(S.turn,S.detail.conversation.turns.length-1);
  S.pending=currentAnnotation()?.label || null;
  renderList(); renderConversation(); renderInspector();
  if(keep) $('transcript').scrollTop=top;
}
function selectTurn(index, start=0, end=null) {
  if(!S.detail || S.busy) return;
  S.turn=Math.max(0,Math.min(index,S.detail.conversation.turns.length-1)); S.start=start; S.end=end??Array.from(currentTurn().text).length;
  S.pending=currentAnnotation()?.label || null; renderConversation(); renderInspector();
  requestAnimationFrame(()=>document.querySelector(`.turn[data-index="${S.turn}"]`)?.scrollIntoView({block:'nearest'}));
}
function turnText(turn) {
  const allPoints=Array.from(turn.text); const limit=turn.id===currentTurn().id&&!S.showFuture?S.end:allPoints.length; const points=allPoints.slice(0,limit); const labels=S.detail.annotations.filter(a=>a.turn_id===turn.id && a.label && a.end<=limit).sort((a,b)=>a.end-b.end);
  const boundaries=[...new Set([0,points.length,...labels.flatMap(a=>[a.start,a.end])])].sort((a,b)=>a-b);
  let output='';
  for(let i=0;i<boundaries.length-1;i++){
    const from=boundaries[i], to=boundaries[i+1]; const active=labels.filter(a=>a.start<=from && a.end>=to);
    const text=esc(points.slice(from,to).join(''));
    output+=active.length?`<mark class="text-mark ${active.some(a=>a.origin==='ai')?'ai-mark':''}">${text}</mark>`:text;
    output+=labels.filter(a=>a.end===to).map(a=>`<button data-decoration="true" class="annotation-marker ${esc(a.label)}" data-ann-end="${a.end}" data-ann-turn="${esc(turn.id)}" data-origin="${esc(a.origin)}" title="${esc(a.origin==='human'?'Người: ':'AI: ')+esc(a.actor)}">${esc(a.label)}<span class="marker-origin">${a.origin==='human'?'H':'AI'}</span></button>`).join('');
  }
  return output+(limit<allPoints.length?'<span data-decoration="true" class="suffix-hint"> … [phần sau ẩn]</span>':'');
}
function renderConversation() {
  const c=S.detail.conversation;
  $('conversation-header').innerHTML=`<div><h2>${esc(c.title)}</h2><div class="conversation-meta"><span class="source-pill">${esc(names[c.source]||c.source)}</span><span>${esc(c.split)} · ${esc(c.language)}</span>${c.meeting_date?`<span>${esc(c.meeting_date)}</span>`:''}<span>${c.turns.length} lượt nói</span>${['synthetic_meeting_to_task','seadialogues'].includes(c.source)?'<span class="source-pill">DATA TỔNG HỢP</span>':''}</div></div><div class="turn-nav"><button id="previous-turn" aria-label="Lượt trước">←</button><button id="next-turn" aria-label="Lượt tiếp theo">→</button></div>`;
  $('previous-turn').onclick=()=>selectTurn(S.turn-1); $('next-turn').onclick=()=>selectTurn(S.turn+1);
  const visible=S.showFuture?c.turns:c.turns.slice(0,S.turn+1);
  const top=$('transcript').scrollTop;
  $('transcript').innerHTML=visible.map((turn,i)=>`<article class="turn ${i===S.turn?'selected':''} ${i>S.turn?'future':''}" data-index="${i}"><div class="line-number">${String(i+1).padStart(2,'0')}</div><div class="turn-body"><div class="turn-meta"><span class="speaker">${esc(turn.speaker)}</span><span class="turn-time">${esc(turn.timestamp||'LƯỢT '+String(i+1).padStart(2,'0'))}</span></div><div class="utterance" data-turn-id="${esc(turn.id)}">${turnText(turn)}</div></div></article>`).join('') + (!S.showFuture && S.turn<c.turns.length-1?`<div class="future-notice"><span>${c.turns.length-S.turn-1} lượt phía sau đang ẩn.<br>AI và dữ liệu train chỉ nhận phần trước điểm chọn.</span><button id="read-next">Đọc tiếp →</button></div>`:'');
  $('transcript').scrollTop=top;
  $('transcript').querySelectorAll('.turn').forEach(node=>node.onclick=(event)=>{if(event.target.closest('[data-decoration]'))return;if(window.getSelection()?.toString())return;selectTurn(Number(node.dataset.index));});
  $('transcript').querySelectorAll('[data-ann-end]').forEach(node=>node.onclick=(event)=>{event.stopPropagation();const a=S.detail.annotations.find(x=>x.turn_id===node.dataset.annTurn && x.end===Number(node.dataset.annEnd));selectTurn(c.turns.findIndex(t=>t.id===a.turn_id),a.start,a.end);});
  if($('read-next')) $('read-next').onclick=()=>selectTurn(S.turn+1);
  $('timeline').innerHTML=c.turns.map((turn,i)=>{const a=S.detail.annotations.find(x=>x.turn_id===turn.id && x.label);return `<button class="${i===S.turn?'selected':''} ${a?.label||''}" data-jump="${i}" aria-label="Đến lượt ${i+1}" title="${i+1}. ${esc(turn.speaker)} · ${a?.label||'Chưa gán'}"></button>`;}).join('');
  $('timeline').querySelectorAll('[data-jump]').forEach(node=>node.onclick=()=>selectTurn(Number(node.dataset.jump)));
  $('turn-position').textContent=`${String(S.turn+1).padStart(2,'0')} / ${c.turns.length}`;
}
function renderInspector() {
  if(!S.detail)return;
  const turn=currentTurn(), a=currentAnnotation(); const selected=Array.from(turn.text).slice(S.start,S.end).join('');
  const history=S.detail.history.filter(x=>x.turn_id===turn.id && x.end===S.end);
  $('inspector-content').innerHTML=`<section class="inspector-section"><div class="section-label">SELECTION <span>END ANCHOR</span></div><div class="selection-title"><span>${esc(turn.speaker)}</span><span>L${S.turn+1} · ${S.start}:${S.end}</span></div><div class="selection-text">${esc(selected)}</div><p class="selection-help">Bôi đen một đoạn để đặt marker ở cuối đoạn.<br>Nhấn vào lượt nói để chọn toàn bộ.</p></section><section class="inspector-section"><div class="section-label">QUYẾT ĐỊNH TẠI ĐÂY</div><div class="label-grid">${['non','fast','deep'].map((label,i)=>`<button class="label-choice ${label} ${S.pending===label?'chosen':''}" data-label="${label}" ${S.busy?'disabled':''}><b>${label}</b><small>${['Không gọi','Xử lý nhanh','Suy luận sâu'][i]} · ${i+1}</small></button>`).join('')}</div><p class="label-description">${S.pending?descriptions[S.pending]:'Chưa gán không đồng nghĩa với non. Chọn một quyết định để tiếp tục.'}</p><div class="provenance-box">${sourceBadge(a?.label?a.origin:null)}<div class="provenance-details">${a?.label?`${esc(a.actor)}<br>${a.origin==='ai'?esc(a.model)+' · cần người duyệt':'Được người dùng gán / xác nhận'}<br>Phiên bản ${a.revision}`:'Điểm này chưa có nhãn. AI chỉ tạo đề xuất khi bạn yêu cầu.'}</div></div><button id="save-human" class="button dark full" ${!S.pending||S.busy?'disabled':''}>${S.busy?'Đang xử lý…':a?.origin==='ai'?'✓ Xác nhận / sửa bằng Người':'✓ Lưu nhãn Người'}</button><button id="ai-suggest" class="button ai-button" ${S.busy||(a?.origin==='human'&&a?.label)?'disabled':''}>✦ ${S.busy?'Đang xử lý…':'Gợi ý bằng Gemini'}</button><button id="remove-label" class="remove-button" ${!a?.label||S.busy?'disabled':''}>Xoá nhãn tại điểm này</button><label class="section-label" for="reason">GHI CHÚ QUYẾT ĐỊNH</label><textarea id="reason" class="reason" placeholder="Vì sao chọn nhãn này? (tuỳ chọn)">${esc(a?.reason||'')}</textarea><p class="selection-help">Bấm gợi ý sẽ gửi ngữ cảnh trước điểm chọn đến Gemini. Khi bạn lưu hoặc xác nhận, nguồn nhãn chuyển thành Người.</p></section><section class="inspector-section"><div class="section-label history-title">LỊCH SỬ TẠI ĐIỂM NÀY <span>${history.length}</span></div>${history.map(event=>`<div class="history-item ${esc(event.origin)}"><div class="history-main">${sourceBadge(event.origin)}<b>${esc(event.label||'Đã xoá')}</b></div><div class="history-time">${esc(event.actor)} · ${new Date(event.updated_at).toLocaleString('vi-VN')}</div><div class="history-reason">${esc(event.reason||'Gán nhãn thủ công')}${event.previous_origin && event.previous_origin!==event.origin?`<br>${esc(event.previous_origin.toUpperCase())} → ${event.origin==='human'?'NGƯỜI':'AI'}`:''}</div></div>`).join('')||'<p class="selection-help">Lịch sử được giữ nguyên qua mỗi lần sửa.</p>'}</section>`;
  document.querySelectorAll('[data-label]').forEach(node=>node.onclick=()=>{const note=$('reason').value;S.pending=node.dataset.label;renderInspector();$('reason').value=note;});
  $('save-human').onclick=()=>saveHuman(); $('ai-suggest').onclick=()=>suggestAI(); $('remove-label').onclick=()=>removeLabel();
}
async function changed() { const id=S.detail.conversation.id; await loadConversation(id,true); await catalog(); await listing(); }
async function saveHuman() {
  if(!S.pending || S.busy)return;
  const body={...anchor(),label:S.pending,actor:$('actor').value.trim(),reason:$('reason').value};
  if(!body.actor){notify('Nhập tên người gán nhãn trước khi lưu.',true);$('actor').focus();return;}
  S.busy=true; $('save-status').textContent='Đang lưu…'; renderInspector();
  try { await api(`/api/conversations/${S.detail.conversation.id}/annotations`,{method:'PUT',body:JSON.stringify(body)});await changed();$('save-status').textContent='Đã lưu · Người'; }
  catch(error){notify(error.message,true);$('save-status').textContent='Chưa lưu';}
  finally{S.busy=false;renderInspector();}
}
async function suggestAI() {
  if(S.busy)return; const body=anchor(); S.busy=true;renderInspector();$('save-status').textContent='Gemini đang đề xuất…';
  try {await api(`/api/conversations/${S.detail.conversation.id}/ai`,{method:'POST',body:JSON.stringify(body)});await changed();notify('Đã lưu đề xuất AI. Bạn có thể sửa hoặc xác nhận thành nhãn Người.');$('save-status').textContent='Đề xuất AI · Chưa duyệt';}
  catch(error){notify(error.message,true);$('save-status').textContent='Không ghi nhãn AI';}
  finally{S.busy=false;renderInspector();}
}
async function removeLabel() {if(S.busy)return;try {await api(`/api/conversations/${S.detail.conversation.id}/annotations`,{method:'DELETE',body:JSON.stringify({...anchor(),actor:$('actor').value.trim()})});await changed();notify('Đã xoá nhãn hiện tại; lịch sử vẫn được giữ.');}catch(error){notify(error.message,true);}}

// Text-node walking ignores inline annotation badges when computing selection offsets.
function selectionOffsets(container, node, offset) {
  const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('[data-decoration]')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
  let count=0,current;
  while((current=walker.nextNode())){if(current===node)return Array.from(current.textContent.slice(0,offset)).length+count;count+=Array.from(current.textContent).length;}
  return null;
}
$('transcript').addEventListener('mouseup',()=>{
  if(S.busy)return;const selection=window.getSelection();if(!selection?.rangeCount||selection.isCollapsed)return;const range=selection.getRangeAt(0);
  const start=range.startContainer.parentElement?.closest('.utterance');const end=range.endContainer.parentElement?.closest('.utterance');
  if(!start||start!==end){notify('Chọn một đoạn trong cùng một lượt nói để đặt điểm gán nhãn.');return;}
  const from=selectionOffsets(start,range.startContainer,range.startOffset),to=selectionOffsets(end,range.endContainer,range.endOffset);
  if(from===null||to===null||from>=to)return;const index=S.detail.conversation.turns.findIndex(t=>t.id===start.dataset.turnId);selection.removeAllRanges();selectTurn(index,from,to);
});
$('source').onchange=async()=>{S.source=$('source').value;await listing();};
let searchTimer;$('search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{S.q=$('search').value;listing().catch(error=>notify(error.message,true));},220);};
document.querySelectorAll('[data-status]').forEach(node=>node.onclick=()=>{S.status=node.dataset.status;document.querySelectorAll('[data-status]').forEach(x=>x.classList.toggle('active',x===node));listing().catch(error=>notify(error.message,true));});
$('load-more').onclick=()=>listing(false).catch(error=>notify(error.message,true));
$('show-future').onchange=()=>{S.showFuture=$('show-future').checked;if(S.detail)renderConversation();};
$('import').onclick=async()=>{const button=$('import');button.disabled=true;button.textContent='Đang nhập dữ liệu…';try{await api('/api/import',{method:'POST'});await catalog();await listing();notify('Đã nhập các nguồn hội thoại có ngữ cảnh.');}catch(error){notify(error.message,true);}finally{button.disabled=false;button.textContent='↻ Nhập / cập nhật dataset';}};
$('export-open').onclick=()=>$('export-dialog').showModal();
$('export-run').onclick=async()=>{const button=$('export-run');button.disabled=true;button.textContent='Đang tạo snapshot…';try{const data=await api('/api/export',{method:'POST',body:JSON.stringify({human_only:$('human-only').checked})});$('export-result').textContent=`✓ Snapshot DVC local đã tạo\n${data.router_records} mẫu router · ${data.human} Người · ${data.ai} AI\n\n${data.path}\n\nPointer: ${data.dvc_pointer}`;}catch(error){$('export-result').textContent=error.message;}finally{button.disabled=false;button.textContent='Tạo snapshot DVC';}};
document.addEventListener('keydown',event=>{if(event.key==='Escape')window.getSelection()?.removeAllRanges();if(['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName))return;if(!S.detail||S.busy)return;if(event.key==='j'||event.key==='ArrowDown'){event.preventDefault();selectTurn(S.turn+1);}else if(event.key==='k'||event.key==='ArrowUp'){event.preventDefault();selectTurn(S.turn-1);}else if(['1','2','3'].includes(event.key)){S.pending=['non','fast','deep'][Number(event.key)-1];renderInspector();}else if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();saveHuman();}});
try {await catalog();if(S.catalog.sources.some(x=>x.source==='synthetic_meeting_to_task'))S.source='synthetic_meeting_to_task';$('source').value=S.source;await listing();if(S.items.length)await loadConversation(S.items[0].id);}catch(error){notify(error.message,true);}
