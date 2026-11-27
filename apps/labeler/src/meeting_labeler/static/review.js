const element = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const labelNames = ['non', 'fast', 'deep'];
const meetingSource = 'synthetic_meeting_to_task';
const windowSource = 'router_live_window';
const realViBatch = 'phase2-real-vi-team-meetings-20261122-v1';
const query = new URLSearchParams(location.search);
const requestedSplit = query.get('split');
const windowSplit = ['train', 'validation', 'test'].includes(requestedSplit) ? requestedSplit : 'test';
const batchControl = element('window-batch');
const sourceNames = {
  [meetingSource]: 'Họp mô phỏng · Tiếng Việt',
  [windowSource]: 'Phase 2 · Cửa sổ transcript',
  real_vi_team_meetings: 'Họp nhóm thật tiếng Việt',
  seadialogues: 'SEADialogues · Hội thoại thường',
  qmsum: 'QMSum · Họp tiếng Anh',
  massive_vi: 'MASSIVE · Câu đơn tiếng Việt',
  v5cd_multiturn_vi: '5CD Multi-Turn · Tiếng Việt',
};
const itemsPerPage = 12;
const drafts = new Map();
const saving = new Set();
const reviewList = element('review-items');
const reviewer = element('reviewer');
const source = element('filter-source');
const label = element('filter-label');
const status = element('filter-status');
let items = [];
let page = 0;

reviewer.value = localStorage.getItem('context-annotator') || '';
reviewer.addEventListener('change', () => {
  localStorage.setItem('context-annotator', reviewer.value.trim());
});

function notify(message, error = false) {
  const feedback = element('review-feedback');
  feedback.textContent = message;
  feedback.classList.toggle('error', error);
  feedback.hidden = false;
}

function contextLink(item) {
  const query = new URLSearchParams({
    conversation: item.conversation_id, turn: item.turn_id, start: item.start, end: item.end,
  });
  return `/?${query}`;
}

function choiceFor(item) {
  return drafts.get(item.id) || {label: item.label, note: ''};
}

function buttonState(item, choice) {
  if (saving.has(item.id)) return {text: 'Đang lưu…', disabled: true};
  if (!item.reviewer) return {text: 'Xác nhận', disabled: false};
  if (item.label !== choice.label || choice.note.trim()) {
    return {text: 'Lưu thay đổi', disabled: false};
  }
  return {text: 'Đã duyệt', disabled: true};
}

function card(item) {
  const choice = choiceFor(item);
  const button = buttonState(item, choice);
  const isWindow = item.source === windowSource;
  const sourceLink = /^https:\/\//i.test(item.window_source_url || '')
    ? `<a class="button studio-link" href="${escape(item.window_source_url)}" target="_blank" rel="noopener">Nguồn gốc</a>`
    : '';
  const context = isWindow ? `<details class="review-evidence review-context">
    <summary>Ngữ cảnh dùng khi định tuyến</summary>
    <p><strong>Transcript trước cửa sổ</strong></p>
    <div class="review-context-text">${escape(item.prior_context || 'Bắt đầu cuộc họp, chưa có transcript trước.')}</div>
    <p><strong>Đề xuất đang mở</strong></p>
    <div class="review-context-text">${escape(item.draft_context || 'Không có đề xuất đang mở trong dữ liệu này.')}</div>
  </details>` : '';
  const evidence = item.evidence.length ? `<details class="review-evidence">
    <summary>Dẫn chứng</summary><ul>
    ${item.evidence.map(ref => `<li>${escape(ref.quote)}</li>`).join('')}
    </ul>
  </details>` : '';
  return `<article class="review-card">
    <div class="review-card-heading">
      <div><h2>${escape(item.title)}</h2>
        <div class="review-meta">${escape(sourceNames[item.window_data_source || item.source] || item.window_data_source || item.source)} · ${escape(item.source_id)} · ${escape(item.split)}${item.window_source_kind ? ` · ${escape(item.window_source_kind)}` : ''}${isWindow ? '' : ` · Lượt ${item.turn_number} · ${escape(item.speaker)}`}</div>
      </div>
      ${isWindow ? sourceLink : `<a class="button studio-link" href="${escape(contextLink(item))}" target="_blank" rel="noopener">Mở ngữ cảnh</a>`}
    </div>
    <blockquote class="review-prefix">${escape(item.prefix)}</blockquote>
    ${context}
    <div class="review-suggestion">
      <span>Đề xuất của ${escape(item.suggested_by)}</span>
      <span class="review-label ${escape(item.suggested_label)}">${escape(item.suggested_label)}</span>
      ${item.uncertainty ? '<span class="review-priority">Ưu tiên duyệt</span>' : ''}
      ${item.reviewer ? `<span class="review-by">Đã duyệt bởi ${escape(item.reviewer)}</span>` : ''}
    </div>
    ${item.suggestion_reason ? `<p>${escape(item.suggestion_reason)}</p>` : ''}
    ${item.uncertainty ? `<p>${escape(item.uncertainty)}</p>` : ''}
    ${evidence}
    <form class="review-fields" data-id="${escape(item.id)}">
      <label>Nhãn của bạn <select name="label">
        ${labelNames.map(value => `<option${value === choice.label ? ' selected' : ''}>${value}</option>`).join('')}
      </select></label>
      <label class="review-note">Ghi chú của bạn
        <input name="note" maxlength="4000" value="${escape(choice.note)}"
          placeholder="${escape(item.reviewer ? item.reason : 'Lý do nếu bạn muốn ghi thêm')}">
      </label>
      <button class="button dark review-commit" type="submit" ${button.disabled ? 'disabled' : ''}>${button.text}</button>
    </form>
  </article>`;
}

function render() {
  const windows = source.value === windowSource;
  const windowBatch = batchControl.value;
  const scoped = items.filter(item =>
    (!source.value || item.source === source.value)
    && (!windows || item.split === windowSplit && (!windowBatch || item.batch_id === windowBatch)));
  const reviewed = scoped.filter(item => item.reviewer).length;
  const scope = element('review-scope');
  scope.hidden = source.value !== meetingSource && !windows;
  if (windows && windowBatch.startsWith('vi-task-pairs-')) {
    scope.textContent = 'Các cặp cùng chủ đề từ họp tiếng Việt có giao việc. Mở Nguồn gốc để đối chiếu từng đoạn.';
  } else if (windows && windowBatch === realViBatch) {
    scope.textContent = 'Cửa sổ từ bản ghi họp nhóm thật, theo mốc thời gian gốc. Kiểm tra transcript với bản ghi khi duyệt.';
  } else if (windows && windowBatch.includes('independent')) {
    scope.textContent = 'Tập song ngữ lưu để đối chiếu, ngoài phạm vi nghiệm thu hiện tại.';
  } else {
    scope.textContent = 'Các mẫu trong nguồn này lấy từ kịch bản họp mô phỏng.';
  }
  const summary = element('window-summary');
  summary.hidden = !windows;
  element('window-rubric').hidden = !windows;
  element('window-splits').hidden = !windows;
  element('window-batches').hidden = !windows || batchControl.options.length < 2;
  if (windows) {
    const groups = new Set(scoped.map(item => item.group_id)).size;
    const distribution = labelNames.map(name => `${name} ${scoped.filter(item => item.label === name).length}`);
    summary.textContent = `${windowSplit} · ${groups} nhóm · ${scoped.length} cửa sổ · ${distribution.join(' · ')}`;
  }
  const download = element('window-export');
  download.hidden = !windows || !reviewed;
  download.href = `/api/review/windows/export?${new URLSearchParams({split: windowSplit, batch: windowBatch})}`;
  element('progress-text').textContent = `${reviewed} / ${scoped.length} nhãn đã duyệt`;
  element('progress').max = Math.max(1, scoped.length);
  element('progress').value = reviewed;
  const matches = scoped.filter(item =>
    (!label.value || item.suggested_label === label.value)
    && (status.value !== 'pending' || !item.reviewer)
    && (status.value !== 'reviewed' || item.reviewer)
    && (status.value !== 'priority' || item.uncertainty && !item.reviewer));
  const pageCount = Math.max(1, Math.ceil(matches.length / itemsPerPage));
  page = Math.min(page, pageCount - 1);
  const visible = matches.slice(page * itemsPerPage, (page + 1) * itemsPerPage);
  reviewList.innerHTML = visible.map(card).join('') || '<p class="review-empty">Không có nhãn phù hợp.</p>';
  document.querySelector('.review-pages').hidden = pageCount === 1;
  element('page-position').textContent = `Trang ${page + 1} / ${pageCount} · ${matches.length} mẫu`;
  element('page-prev').disabled = page === 0;
  element('page-next').disabled = page === pageCount - 1;
}

async function loadItems(preferredSource = source.value) {
  const response = await fetch('/api/review', {cache: 'no-store'});
  if (!response.ok) throw new Error('Không tải được danh sách nhãn.');
  const result = await response.json();
  items = result.items.sort((a, b) => Number(Boolean(b.uncertainty)) - Number(Boolean(a.uncertainty)));
  const batches = [...new Set(items.filter(item => item.source === windowSource && item.split === windowSplit)
    .map(item => item.batch_id).filter(Boolean))].sort();
  const requestedBatch = batchControl.value || query.get('batch');
  batchControl.replaceChildren(...batches.map(name => {
    const title = name.startsWith('vi-task-pairs-') ? 'Họp thật · Bàn và giao việc'
      : name === realViBatch ? 'Test mới · Họp nhóm tiếng Việt'
      : name.includes('independent') ? 'Lưu đối chiếu · Test song ngữ' : 'Đợt duyệt ban đầu';
    return new Option(title, name);
  }));
  if (batches.includes(requestedBatch)) batchControl.value = requestedBatch;
  else if (windowSplit === 'test') {
    const original = batches.find(name => name.startsWith('phase2-window-review-'));
    if (batches.includes(realViBatch)) batchControl.value = realViBatch;
    else if (original) batchControl.value = original;
  }
  const sources = new Set(items.map(item => item.source));
  source.replaceChildren(new Option('Tất cả nguồn', ''));
  for (const name of sources) source.add(new Option(sourceNames[name] || name, name));
  source.value = sources.has(preferredSource) ? preferredSource : '';
  render();
}

for (const control of [source, label, status, batchControl]) control.addEventListener('change', () => {
  page = 0;
  render();
});
element('page-prev').onclick = () => { page -= 1; render(); reviewList.scrollIntoView(); };
element('page-next').onclick = () => { page += 1; render(); reviewList.scrollIntoView(); };

reviewList.addEventListener('input', event => {
  const form = event.target.closest('form[data-id]');
  if (!form) return;
  const item = items.find(row => row.id === form.dataset.id);
  const choice = {label: form.elements.label.value, note: form.elements.note.value};
  drafts.set(item.id, choice);
  const button = form.querySelector('button');
  const state = buttonState(item, choice);
  button.textContent = state.text;
  button.disabled = state.disabled;
});

reviewList.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const item = items.find(row => row.id === form.dataset.id);
  if (!item || saving.has(item.id)) return;
  const actor = reviewer.value.trim();
  if (!actor) {
    notify('Nhập tên người duyệt trước khi xác nhận.', true);
    reviewer.focus();
    return;
  }
  const choice = choiceFor(item);
  const reason = choice.note.trim()
    || (choice.label === item.suggested_label ? item.suggestion_reason : '')
    || `Người duyệt chọn ${choice.label}.`;
  const button = form.querySelector('button');
  button.disabled = true;
  button.textContent = 'Đang lưu…';
  saving.add(item.id);
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(item.conversation_id)}/annotations`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        turn_id: item.turn_id, start: item.start, end: item.end, expected_revision: item.revision,
        label: choice.label, actor, reason,
      }),
    });
    if (response.status === 409) {
      drafts.delete(item.id);
      await loadItems();
      throw new Error('Nhãn này vừa thay đổi. Đã tải lại để bạn kiểm tra trước khi lưu.');
    }
    const saved = await response.json();
    if (!response.ok) throw new Error(typeof saved.detail === 'string' ? saved.detail : 'Chưa lưu được nhãn.');
    Object.assign(item, {label: saved.label, reason: saved.reason, reviewer: saved.actor, revision: saved.revision});
    drafts.delete(item.id);
    notify(`Đã lưu ${saved.label} · ${item.title}${item.source === windowSource ? '' : ` · Lượt ${item.turn_number}`}`);
  } catch (error) {
    notify(error.message, true);
  } finally {
    saving.delete(item.id);
    render();
  }
});

try {
  element('window-splits').querySelector(`[data-split="${windowSplit}"]`).setAttribute('aria-current', 'page');
  await loadItems(query.get('source') || meetingSource);
} catch (error) {
  element('progress-text').textContent = 'Chưa tải được danh sách';
  notify(error.message, true);
}
