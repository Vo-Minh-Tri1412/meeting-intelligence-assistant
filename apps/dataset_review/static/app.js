'use strict';
const $ = id => document.getElementById(id);
const names = {MATCH:'A. Khớp với audio', MISMATCH:'B. Sai hoặc thiếu nội dung', UNCERTAIN:'C. Không nghe rõ / Không xác minh được', OTHER:'D. Khác'};
const warningNames = {
 SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES:'Transcript xung đột: cùng audio có nhiều bản lời khác nhau.',
 FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS:'File có cảnh báo giải mã; hãy lưu ý khi nghe.',
 PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS:'Kết quả giải mã audio chưa đồng nhất giữa các lượt kiểm tra.',
 MISSING_TRANSCRIPT:'Audio chưa có transcript gắn trực tiếp.',
 DUPLICATE_COPY_NOT_INDEPENDENT_SAMPLE:'Có khả năng bị trùng; không tính như một mẫu độc lập.',
 NONSTANDARD_MEDIA_EXTENSION:'Tên đuôi file khác chuẩn thông thường.',
 NO_SPEECH_LABEL_REQUIRES_LISTENING:'Nhãn không có tiếng nói cần người nghe xác nhận.',
 UNFILLED_ANNOTATION_TEMPLATE:'Mẫu nhãn thời gian chưa được người review hoàn thiện.',
 INLINE_NOISE_MARKER:'Transcript có dấu chỉ nhiễu; ý nghĩa/nội dung cần kiểm tra.',
 NON_NFC_TEXT:'Văn bản dùng cách mã hóa dấu Unicode khác; bản gốc được giữ nguyên.',
 QUIET_RECORDING_INDICATOR:'Âm lượng nhỏ theo phép đo tự động; chưa phải file hỏng.',
 EXTENDED_QUIET_INDICATOR:'Có khoảng âm lượng nhỏ kéo dài.',
 RANGE_OVERSHOOT_INDICATOR:'Đỉnh tín hiệu có giá trị cao; cần lưu ý méo/rè khi nghe.',
 ANNOTATION_GAP:'Nhãn thời gian có khoảng trống; có thể là khoảng im lặng hợp lệ.',
 MULTIPLE_EXPLICIT_SPLITS:'Nguồn metadata dùng nhiều nhãn split cho mẫu này.',
 SPLIT_LABEL_NAMESPACE_DIFFERENCE_EVAL_TEST:'Pilot gọi là eval, bộ ASR gọi là test; cần đối chiếu quy ước.',
 EMPTY_TEXT:'Có reference rỗng; cần xác nhận có lời nói hay không.',
 DECODE_FAILED:'D1 chưa giải mã được bằng decoder đã có.'
};
let csrf='', setId='starter', tokens=[], current=null, position=0, dirty=false, busy=false, savedCount=0, sourceReady=false;
function playbackState(text){$('playbackStatus').textContent=text;}
function volumeState(){const a=$('audio');$('volume').value=Math.round(a.volume*100);$('volumeValue').textContent=a.muted?'Đang tắt tiếng':`${Math.round(a.volume*100)}%`;$('mute').textContent=a.muted?'Bật tiếng':'Tắt tiếng';}
function mediaFailure(text){playbackState('Không phát được.');message('audioError',text+' Không thay audio khác; bạn có thể chọn C/D để ghi nhận.');}
function activePlaybackState(){const a=$('audio');if(!sourceReady||a.error)return;if(a.ended)playbackState('Đã phát hết.');else if(!a.paused)playbackState(a.muted||a.volume===0?'Đang phát — trình phát đang tắt tiếng hoặc âm lượng bằng 0.':'Đang phát.');else playbackState(a.currentTime>0?'Tạm dừng.':'Audio sẵn sàng phát.');}
async function api(url, options={}) {
 const response=await fetch(url,{...options,headers:{'Content-Type':'application/json','X-Review-Token':csrf,...options.headers}});
 if(!response.ok){let message=await response.text();try{const body=JSON.parse(message);message=typeof body.detail==='string'?body.detail:'Dữ liệu nhập chưa hợp lệ.';}catch{}throw new Error(message);}
 return response.json();
}
function message(id,text){$(id).textContent=text;$(id).hidden=!text;}
function verdict(){return document.querySelector('input[name="verdict"]:checked')?.value || null;}
function selectedReference(){return document.querySelector('input[name="reference"]:checked')?.value || null;}
function customVisibility(){const active=verdict()==='OTHER';$('customBox').hidden=!active&&!$('custom').value;$('kept').hidden=active||!$('custom').value;$('custom').required=active;$('custom').setCustomValidity(active&&!$('custom').value.trim()?'Vui lòng nhập câu trả lời riêng cho D.':'');}
function changed(){dirty=true;$('saveStatus').textContent='Có thay đổi chưa lưu';message('saveError','');customVisibility();}
function canLeave(){
 if(!dirty)return Promise.resolve(true);
 return new Promise(resolve=>{
  const dialog=$('leaveDialog');
  const done=value=>{dialog.close();dialog.oncancel=null;resolve(value);};
  $('stay').onclick=()=>done(false);$('discard').onclick=()=>done(true);
  dialog.oncancel=event=>{event.preventDefault();done(false);};dialog.showModal();
 });
}
async function loadSet(nextSet, ask=true){
 if(busy)return;
 if(ask&&!await canLeave()){$('set').value=setId;return;}
 busy=true;
 try{const data=await api('/api/sets/'+nextSet);setId=nextSet;localStorage.setItem('d2.lastSet',setId);tokens=data.tokens;savedCount=data.saved_count;position=Math.max(0,tokens.indexOf(data.resume));$('set').value=setId;await loadItem();message('globalError','');}
 catch(error){message('globalError',error.message);}finally{busy=false;}
}
async function loadItem(){
 sourceReady=false;playbackState('Audio đang tải.');$('replay').disabled=true;
 $('audio').pause();$('audio').removeAttribute('src');$('audio').load();
 const data=await api('/api/items/'+tokens[position]);current=data;dirty=false;
 $('item').hidden=false;$('position').textContent=`${position+1}/${tokens.length}`;$('dataset').textContent=data.dataset;$('sample').textContent=data.short_id;
 $('progress').textContent=`${savedCount}/${tokens.length} mẫu có review đã lưu`;
 $('duration').textContent=data.duration_s==null?'D1 chưa xác minh thời lượng.':`Thời lượng theo D1: ${data.duration_s.toFixed(2)} giây`;
 message('audioError',data.audio_error||'');$('replay').disabled=!!data.audio_error;
 if(!data.audio_error){sourceReady=true;$('audio').src='/api/audio/'+data.token;}else playbackState('Không phát được.');
 const indicators=data.audio_indicators||{};
 message('signalWarning',indicators.rms===0&&indicators.peak===0?'D1 đo RMS và peak bằng 0: nguồn nghi im lặng. Thanh tiến độ có thể chạy nhưng không tạo tiếng. Không tự suy luận transcript đúng.':data.warnings.includes('QUIET_RECORDING_INDICATOR')?'D1 đo mức tín hiệu rất thấp. Đây là chỉ báo kỹ thuật, không tự coi mẫu là hỏng hoặc không có lời nói.':'');
 volumeState();
 $('references').replaceChildren();
 const available=data.references.filter(r=>r.text!==null);
 $('missing').hidden=available.length>0;
 for(const [index,reference] of data.references.entries()){
  const card=document.createElement('div');card.className='reference';
  const label=document.createElement('label');
  if(reference.text!==null){const radio=document.createElement('input');radio.type='radio';radio.name='reference';radio.value=reference.key;radio.checked=available.length===1&&available[0]?.key===reference.key;radio.addEventListener('change',changed);label.append(radio,document.createTextNode(` ${index===0?'Reference từ nguồn':'Reference thay thế '+index} — chọn để đối chiếu, chưa xác minh`));}
  else label.textContent='Reference chưa đọc được';
  const text=document.createElement('pre');text.textContent=reference.text===null?reference.error:(reference.text||'(Reference rỗng)');card.append(label,text);
  const source=document.createElement('small');source.textContent=`Nguồn: ${reference.source}, dòng ${reference.line}`;card.append(source);
  if(!reference.d1_match){const note=document.createElement('p');note.className='error';note.textContent='Reference khác D1 hoặc không đọc được. Cần kiểm tra lại.';card.append(note);}
  $('references').append(card);
 }
 $('warnings').replaceChildren();
 for(const warning of data.warnings){const line=document.createElement('li');line.textContent=warningNames[warning]||'Một cờ tự động D1 cần xem xét: '+warning;$('warnings').append(line);}
 if(!data.warnings.length){const line=document.createElement('li');line.textContent='Chưa có cảnh báo tự động cụ thể. Điều này không xác nhận transcript đúng.';$('warnings').append(line);}
 $('form').reset();$('speed').value='1';$('audio').playbackRate=1;message('saveError','');
 $('stale').hidden=!data.stale;$('previous').hidden=!data.stale;
 if(data.stale){const old=data.review;$('previousText').textContent=`${names[old.verdict]}\nCâu trả lời D: ${old.custom_response}\nGhi chú: ${old.notes}\nĐã lưu: ${old.reviewed_at}`;}
 if(data.review&&!data.stale){
  document.querySelector(`input[name="verdict"][value="${data.review.verdict}"]`).checked=true;
  $('custom').value=data.review.custom_response;$('notes').value=data.review.notes;
  for(const radio of document.querySelectorAll('input[name="reference"]'))radio.checked=radio.value===data.review.selected_reference_key;
 }
 $('saveStatus').textContent=data.stale?'Cần review lại; chưa lưu kết luận mới':data.review?'Đã lưu nhận xét':'Chưa lưu nhận xét';customVisibility();
 $('prev').disabled=position===0;$('next').disabled=position===tokens.length-1;
 await api('/api/position',{method:'POST',body:JSON.stringify({set_id:setId,token:data.token})});
}
async function navigate(offset){if(busy||!await canLeave())return;busy=true;const old=position;try{position+=offset;await loadItem();}catch(error){position=old;message('globalError',error.message);}finally{busy=false;}}
$('set').addEventListener('change',()=>loadSet($('set').value));
$('prev').onclick=()=>navigate(-1);$('next').onclick=()=>navigate(1);
$('form').addEventListener('input',changed);$('form').addEventListener('change',customVisibility);
$('audio').addEventListener('error',()=>{const a=$('audio');if(sourceReady&&a.error){const reasons={1:'Yêu cầu phát bị ngắt.',2:'Không tải được audio. Kiểm tra app local còn chạy và thử tải lại mẫu.',3:'Trình duyệt không giải mã được audio.',4:'Trình duyệt không hỗ trợ định dạng này hoặc file bị lỗi.'};mediaFailure(reasons[a.error.code]||'Không phát được audio.');}});
for(const event of ['loadstart','waiting','stalled'])$('audio').addEventListener(event,()=>{if(sourceReady&&!$('audio').error)playbackState('Audio đang tải.');});
for(const event of ['loadedmetadata','canplay','playing','pause','ended'])$('audio').addEventListener(event,activePlaybackState);
$('audio').addEventListener('volumechange',()=>{volumeState();activePlaybackState();});
$('volume').oninput=()=>{$('audio').volume=Number($('volume').value)/100;};
$('mute').onclick=()=>{$('audio').muted=!$('audio').muted;};
$('replay').onclick=()=>{if(!sourceReady)return;try{$('audio').currentTime=0;$('audio').play().catch(error=>mediaFailure(error.name==='NotAllowedError'?'Trình duyệt chặn phát tự động. Hãy bấm nút phát trực tiếp.':'Không phát được audio. Hãy thử tải lại mẫu.'));}catch{mediaFailure('Chưa tua được audio; hãy chờ tải xong rồi thử lại.');}};
$('speed').onchange=()=>{$('audio').playbackRate=Number($('speed').value);};
$('form').onsubmit=async event=>{
 event.preventDefault();if(busy||!current)return;
 if(!verdict()){message('saveError','Hãy chọn một kết luận A/B/C/D.');return;}
 if(['MATCH','MISMATCH'].includes(verdict())&&current.references.some(r=>r.text!==null)&&!selectedReference()){message('saveError','Hãy chọn rõ reference bạn muốn đối chiếu trước khi lưu A/B.');return;}
 if(verdict()==='OTHER'&&!$('custom').value.trim()){message('saveError','Lựa chọn D cần câu trả lời riêng.');$('custom').focus();return;}
 busy=true;$('save').disabled=true;$('form').inert=true;$('references').inert=true;$('set').disabled=true;
 try{
  const review=await api('/api/reviews/'+current.token,{method:'POST',body:JSON.stringify({set_id:setId,verdict:verdict(),custom_response:$('custom').value,notes:$('notes').value,selected_reference_key:selectedReference(),context_hash:current.context_hash,expected_revision:current.review?.revision||0})});
  current.review=review;current.stale=false;dirty=false;$('stale').hidden=true;$('previous').hidden=true;$('saveStatus').textContent='Đã lưu nhận xét';message('saveError','');const progress=await api('/api/sets/'+setId);savedCount=progress.saved_count;$('progress').textContent=`${savedCount}/${tokens.length} mẫu có review đã lưu`;
 }catch(error){message('saveError',error.message);}finally{busy=false;$('save').disabled=false;$('form').inert=false;$('references').inert=false;$('set').disabled=false;}
};
window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
(async()=>{try{const data=await api('/api/bootstrap');csrf=data.csrf_token;for(const option of $('set').options)option.textContent=option.value==='starter'?`Bắt đầu · ${data.sets.starter} mẫu`:`Toàn bộ D1 · ${data.sets.full} mẫu`;await loadSet(localStorage.getItem('d2.lastSet')==='full'?'full':'starter',false);}catch(error){message('globalError',error.message);}})();
