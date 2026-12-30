import {
  assetReplacePrompt,
  editSignature,
  isEditDirty,
  leavePromptNeeded,
  replaceCancelledNotice,
  restoreNoticeClearsDirty,
  saveNoticeClearsDirty,
  transcriptReplacePrompt,
  unsavedHintText,
} from '/edit-dirty.js';
import { dispatch } from '/core.js';
import { calculateEdit } from '/edit-core.js';
import { partialReview } from '/review-hint.js';
import { restoreStatus } from '/restore-status.js';
import { appendTrackDurationTip, time } from '/status-tip.js';
import { suggestionFilters, suggestionMeta, summarizeSuggestions, visibleSuggestions } from '/suggestion-kind.js';
import { acceptListedCuts, defaultSuggestionRules, fieldsFromRules, rulesFromFields } from '/suggestion-rules.js';
import { jobPollError, jobStageText } from '/job-status.js';
import { classifyDrop } from '/drop-file.js';
import { seekUsInBar } from '/seek-bar.js';
import { markRangeFromPlayhead } from '/mark-range.js';
import { editActionNotice } from '/edit-notice.js';
import { selectionRangeStyle } from '/selection-range.js';
import { cutVisibleText } from '/cut-visible.js';
import { cutEstimateText, exportFinishedText, skippedPlayheadUs } from '/edit-preview.js';
import { plainMediaError } from '/media-error.js';
import { cutAlreadyRemoved, redundantCutNotice } from '/redundant-cut.js';
import { srtImportNotice } from '/srt-import.js';
import { stepHit, transcriptHitIndexes, transcriptSearchLabel } from '/transcript-search.js';
import { matchShortcut } from '/shortcuts.js';
import { shortcutHelp } from '/shortcuts.js';

const el = id => document.getElementById(id);
const player = el('player');
const unit = 1_000_000;
const THEME_KEY = 'transcript-cut-theme';
let pointerLabel = '';
let focusLabel = '';

function readStoredTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function systemTheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme, source) {
  const root = document.documentElement;
  root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  root.dataset.themeSource = source;
  root.dataset.themeReady = 'true';
  const button = el('theme');
  if (!button) return;
  const dark = root.dataset.theme === 'dark';
  button.setAttribute('aria-pressed', String(dark));
  const name = dark ? '深色' : '浅色';
  button.title = source === 'saved' ? `当前${name}，点击切换` : `当前跟随系统（${name}），点击切换`;
}

function initTheme() {
  const stored = readStoredTheme();
  applyTheme(stored ?? systemTheme(), stored ? 'saved' : 'system');
  el('theme')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, next); } catch { /* 隐私模式或配额不足时仍切换当前页 */ }
    applyTheme(next, 'saved');
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!readStoredTheme()) applyTheme(systemTheme(), 'system');
  });
}

function currentUs() {
  const seconds = Number.isFinite(player.currentTime) ? player.currentTime : 0;
  return Math.max(0, Math.round(seconds * unit));
}

function paintTimelineStatus() {
  const readout = el('timeline-readout');
  if (!readout) return;
  const here = state.asset ? `当前位置 ${time(currentUs())}` : '';
  const mark = focusLabel || pointerLabel;
  if (here && mark) readout.textContent = `${here} · ${mark}`;
  else if (mark) readout.textContent = mark;
  else if (here) readout.textContent = here;
  else readout.textContent = '导入视频后，时间轴会标出保留段和剪除段。悬停或聚焦可查看当前位置';
}

function placePlayhead() {
  const head = document.querySelector('#timeline .playhead');
  if (!head || !state.asset?.duration_us) return;
  const ratio = Math.min(1, Math.max(0, currentUs() / state.asset.duration_us));
  head.style.left = ratio >= 1 ? 'calc(100% - 2px)' : `${ratio * 100}%`;
}

const freshHistory = () => ({ operations: [], cursor: 0 });
const state = {
  asset: null, spans: [], history: freshHistory(), plan: null,
  suggestions: [], selection: null, revision: 0, whisper: false,
  busy: false, exporting: false, exportJobId: '', listenUntil: null,
  rules: defaultSuggestionRules(),
};
let rows = new Map();
let activeRow;
let savedSignature = editSignature(state.spans, state.history);
let suggestionFilter = 'all';
let searchQuery = '';
let searchCursor = 0;
let exportTicket = 0;
initTheme();

function editIsDirty() {
  return isEditDirty(state.spans, state.history, savedSignature);
}

function markClean() {
  savedSignature = editSignature(state.spans, state.history);
  paintUnsavedHint();
}

function paintUnsavedHint() {
  const hint = el('unsaved-hint');
  if (!hint) return;
  const text = unsavedHintText(editIsDirty());
  hint.textContent = text;
  hint.hidden = !text;
}

async function request(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    throw new Error(jobPollError(error));
  }
  const text = await response.text();
  let value = {};
  if (text) {
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new Error(jobPollError(error));
    }
  }
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}

const post = (path, data) => request(path, {
  method: 'POST',
  body: data === undefined ? undefined : JSON.stringify(data),
  headers: { 'Content-Type': 'application/json' },
});
const assetPath = action => `/api/assets/${state.asset.id}/${action}`;

function readableError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '操作未能完成');
  return plainMediaError(message);
}

function notice(text, error = false) {
  const region = el('status');
  region.textContent = text;
  region.hidden = !text;
  region.classList.toggle('error', error);
  if (restoreNoticeClearsDirty(text, error)) markClean();
}

function controls() {
  const ready = !!state.asset && !state.busy;
  el('demo').disabled = state.busy;
  el('empty-video').disabled = state.busy;
  el('video-file').disabled = state.busy;
  el('convert-file').disabled = state.busy;
  el('srt-file').disabled = !ready;
  el('project-file').disabled = !ready;
  el('save-project').disabled = !ready;
  el('transcribe').disabled = !ready || !state.whisper;
  el('language').disabled = !ready || !state.whisper;
  el('preview').disabled = !state.asset;
  el('undo').disabled = !ready || state.history.cursor === 0;
  el('redo').disabled = !ready || state.history.cursor === state.history.operations.length;
  el('export').disabled = !ready || state.exporting || !state.plan?.kept.length;
  el('remove').disabled = state.busy;
  el('correct').disabled = state.busy || !state.selection?.span;
  const accept = el('accept-suggestions');
  if (accept) {
    const coveredNow = (start, end) => state.plan?.deleted.some(cut => cut.start_us <= start && end <= cut.end_us);
    const listed = visibleSuggestions(
      state.suggestions.filter(item => !coveredNow(item.start_us, item.end_us)),
      suggestionFilter,
    ).length;
    accept.disabled = state.busy || !state.asset || listed === 0;
  }
}

async function perform(message, operation) {
  state.busy = true;
  controls();
  notice(message);
  try {
    await operation();
  } catch (error) {
    notice(readableError(error), true);
  } finally {
    state.busy = false;
    controls();
  }
}

function requestEdit(action, operation, spans, history) {
  const result = calculateEdit(dispatch, {
    duration_us: state.asset.duration_us, spans, history, action, operation, rules: state.rules,
  });
  if (result.error) throw new Error(result.error);
  return result;
}

function acceptEdit(result) {
  Object.assign(state, result);
  state.revision++;
  markDownloadsStale();
  render();
  paintUnsavedHint();
}

function markDownloadsStale() {
  const downloads = el('downloads');
  if (!downloads || downloads.hidden) return;
  const label = el('export-version');
  if (label && !label.textContent.startsWith('上一版成片')) {
    label.textContent = label.textContent.replace(/^成片/, '上一版成片');
  }
  downloads.querySelectorAll('a').forEach(link => link.remove());
  if (el('export-stale')) return;
  const note = element('span', 'export-stale', '已变更，请重新导出');
  note.id = 'export-stale';
  downloads.append(note);
}

function recalculate(action = 'plan', operation = null) {
  acceptEdit(requestEdit(action, operation, state.spans, state.history));
}

function replaceSpans(spans) {
  state.spans = spans;
  state.history = freshHistory();
  state.selection = null;
  recalculate();
  showSelection();
}

function allowReplacingTranscript() {
  if (!editIsDirty()) return true;
  if (window.confirm(transcriptReplacePrompt)) return true;
  notice(replaceCancelledNotice);
  return false;
}

function confirmReplaceAsset() {
  if (!editIsDirty()) return true;
  if (window.confirm(assetReplacePrompt)) return true;
  notice(replaceCancelledNotice);
  return false;
}

function setAsset(asset, name, message, { confirmed = false } = {}) {
  if (!confirmed && !confirmReplaceAsset()) return;
  abandonJobView();
  state.asset = asset;
  el('filename').textContent = name;
  el('empty-video').hidden = true;
  el('downloads').hidden = true;
  player.hidden = false;
  player.src = asset.media_url;
  el('preview').checked = false;
  state.listenUntil = null;
  suggestionFilter = 'all';
  replaceSpans(asset.spans);
  markClean();
  notice(appendTrackDurationTip(message, asset.video_duration_us, asset.audio_duration_us));
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function covered(start, end) {
  return cutAlreadyRemoved(state.plan.deleted, start, end);
}

function paintCutVisible(plan, asset) {
  const node = el('cut-visible');
  if (!node) return;
  const removedUs = Math.max(0, asset.duration_us - plan.output_duration_us);
  const text = cutVisibleText({
    ranges: plan.deleted.map(cut => `${time(cut.start_us)} – ${time(cut.end_us)}`),
    removedLabel: time(removedUs),
  });
  node.textContent = text;
  node.hidden = !text;
}

function transcriptLines() {
  return state.spans.map(span => ({ text: rows.get(span.id)?.text ?? span.text ?? '' }));
}

function applyTranscriptSearch({ reveal = false } = {}) {
  const hits = transcriptHitIndexes(transcriptLines(), searchQuery);
  if (searchCursor >= hits.length) searchCursor = 0;
  for (const { button } of rows.values()) {
    button.classList.remove('search-hit', 'search-current');
    button.removeAttribute('aria-current');
  }
  hits.forEach((index, order) => {
    const button = rows.get(state.spans[index]?.id)?.button;
    if (!button) return;
    button.classList.add('search-hit');
    if (order === searchCursor) {
      button.classList.add('search-current');
      button.setAttribute('aria-current', 'true');
    }
  });
  const count = el('transcript-search-count');
  const querying = searchQuery.trim().length > 0;
  if (count) count.textContent = querying ? transcriptSearchLabel(hits.length, searchCursor) : '';
  const movable = hits.length > 1;
  el('transcript-prev').disabled = !movable;
  el('transcript-next').disabled = !movable;
  if (reveal && hits.length) {
    rows.get(state.spans[hits[searchCursor]]?.id)?.button?.scrollIntoView({ block: 'nearest' });
  }
}

function moveSearch(direction) {
  const hits = transcriptHitIndexes(transcriptLines(), searchQuery);
  if (hits.length < 2) {
    applyTranscriptSearch({ reveal: true });
    return;
  }
  searchCursor = stepHit(hits.length, searchCursor, direction);
  applyTranscriptSearch({ reveal: true });
}

function render() {
  const { plan, asset, spans, history } = state;
  const corrected = new Map();
  for (const op of history.operations.slice(0, history.cursor)) {
    if (op.kind === 'correct') corrected.set(op.span_id, op.text);
  }
  rows = new Map();
  activeRow = undefined;
  const partial = new Set(plan.partial_span_ids);
  const transcript = el('transcript');
  transcript.replaceChildren();
  if (!spans.length) transcript.append(element('p', 'empty-copy', state.asset ? '导入 SRT 或自动转写后，点击文字定位原视频。' : '先导入视频，再导入 SRT 或自动转写。点一句即可定位原视频。'));
  el('select-help').hidden = spans.length < 2;
  const review = partialReview(spans, plan.partial_span_ids);
  const reviewBar = el('review');
  reviewBar.hidden = !review;
  if (review) {
    el('review-text').textContent = review.message;
    const locate = el('review-locate');
    locate.textContent = review.locateLabel;
    locate.onclick = () => {
      const span = spans.find(item => partial.has(item.id));
      if (span) selectSpan(span, false);
    };
  }
  for (const span of spans) {
    const removed = covered(span.start_us, span.end_us);
    const button = element('button', `row${removed ? ' removed' : ''}`, '');
    button.type = 'button';
    const text = corrected.get(span.id) ?? span.text;
    const badge = removed ? '已剪除' : partial.has(span.id) ? '字幕需复核' : '';
    button.append(element('span', 'time', time(span.start_us)), element('span', 'line', text || '（空字幕）'), element('small', '', badge));
    button.onclick = event => selectSpan(span, event.shiftKey);
    rows.set(span.id, { button, text });
    transcript.append(button);
  }
  renderTimeline(plan);
  el('duration').textContent = time(asset.duration_us);
  el('output-duration').textContent = time(plan.output_duration_us);
  el('cut-duration').textContent = time(asset.duration_us - plan.output_duration_us);
  paintCutVisible(plan, asset);
  const available = state.suggestions.filter(s => !covered(s.start_us, s.end_us));
  const counts = summarizeSuggestions(available);
  const visible = visibleSuggestions(available, suggestionFilter);
  renderSuggestionRules(visible.length);
  renderSuggestionFilters(counts);
  const suggestions = el('suggestions');
  suggestions.replaceChildren();
  el('suggestion-count').textContent = available.length ? `${available.length} 个待复听` : '';
  if (!visible.length) {
    const empty = !spans.length
      ? '载入转写稿后，在这里复听口头禅、重复句和长停顿。'
      : available.length
        ? '这一类里没有待复听的建议。'
        : '当前没有待复听的建议。';
    suggestions.append(element('p', 'empty-copy', empty));
  }
  for (const s of visible) {
    const meta = suggestionMeta(s.kind);
    const label = s.reason || meta.label;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `suggestion ${meta.id}`;
    button.title = `${label}（${time(s.start_us)} – ${time(s.end_us)}，点击复听并选定）`;
    button.append(element('span', 'kind', meta.label), element('span', 'reason', label), element('span', 'suggestion-time', time(s.start_us)));
    button.addEventListener('click', () => {
      state.selection = {
        span: s.kind === 'pause' ? null : spans.find(span => span.id === s.span_id),
        label,
      };
      showSelection(s.start_us, s.end_us);
      listen(s.start_us, s.end_us);
    });
    suggestions.append(button);
  }
  if (state.selection) showSelection();
  updatePlayback();
  controls();
  applyTranscriptSearch();
}

function renderSuggestionRules(listed) {
  const form = el('suggestion-rules');
  const accept = el('accept-suggestions');
  if (!form || !accept) return;
  form.hidden = state.spans.length === 0;
  accept.disabled = state.busy || !state.asset || listed === 0;
}

function applySuggestionRulesFromForm() {
  state.rules = rulesFromFields({
    pauseSeconds: Number(el('pause-threshold').value),
    paddingSeconds: Number(el('pause-padding').value),
    fillerText: el('filler-words').value,
  });
  if (state.asset) recalculate();
}

function writeSuggestionRules(rules) {
  state.rules = rules?.pause_threshold_us == null ? defaultSuggestionRules() : {
    pause_threshold_us: rules.pause_threshold_us,
    padding_us: rules.padding_us,
    fillers: [...(rules.fillers || [])],
  };
  const fields = fieldsFromRules(state.rules);
  el('pause-threshold').value = fields.pauseSeconds;
  el('pause-padding').value = fields.paddingSeconds;
  el('filler-words').value = fields.fillerText;
}

function acceptListedSuggestions() {
  const covered = (start, end) => state.plan?.deleted.some(cut => cut.start_us <= start && end <= cut.end_us);
  const available = state.suggestions.filter(item => !covered(item.start_us, item.end_us));
  const listed = visibleSuggestions(available, suggestionFilter);
  if (!listed.length) return;
  recalculate('apply', acceptListedCuts(listed));
  notice(`已采纳 ${listed.length} 条建议。撤销一次即可全部恢复。`);
}

function renderSuggestionFilters(counts) {
  const bar = el('suggestion-filters');
  if (!bar) return;
  bar.hidden = state.spans.length === 0;
  bar.dataset.filter = suggestionFilter;
  bar.replaceChildren();
  if (bar.hidden) return;
  for (const filter of suggestionFilters) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(suggestionFilter === filter.id));
    const count = counts[filter.id] || 0;
    tab.textContent = count ? `${filter.label} ${count}` : filter.label;
    tab.onclick = () => {
      suggestionFilter = filter.id;
      render();
    };
    bar.append(tab);
  }
}

function selectSpan(span, extend) {
  const anchor = (extend && state.selection?.anchor) || span.id;
  const anchorIndex = state.spans.findIndex(item => item.id === anchor);
  const nextIndex = state.spans.findIndex(item => item.id === span.id);
  const startIndex = Math.min(anchorIndex, nextIndex);
  const endIndex = Math.max(anchorIndex, nextIndex);
  const selected = state.spans.slice(startIndex, endIndex + 1);
  const start = selected[0].start_us;
  const end = selected.reduce((latest, item) => Math.max(latest, item.end_us), start);
  state.selection = selected.length === 1 ? { anchor, span } : {
    anchor,
    ids: new Set(selected.map(item => item.id)),
    label: `已选 ${selected.length} 行`,
  };
  player.pause();
  state.listenUntil = null;
  el('preview').checked = false;
  player.currentTime = start / unit;
  showSelection(start, end);
  rows.get(span.id)?.button?.scrollIntoView({ block: 'nearest' });
}

function showSelection(start, end) {
  const selection = state.selection;
  el('selection').hidden = !selection;
  el('selection-dock').hidden = !selection;
  for (const [id, { button }] of rows) {
    const selected = id === selection?.span?.id || Boolean(selection?.ids?.has(id));
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  if (!selection) {
    paintSelectionRange();
    paintCutEstimate();
    return;
  }
  const text = rows.get(selection.span?.id)?.text;
  el('selected-text').textContent = [selection.label || (selection.span ? '已选 1 行' : ''), text].filter(Boolean).join(' · ') || '当前字幕为空';
  el('selected-text').title = el('selected-text').textContent;
  if (start !== undefined) {
    el('start').value = secondsField(start);
    el('end').value = secondsField(end);
  }
  paintSelectionRange();
  controls();
  paintCutEstimate();
}

function secondsField(us) {
  return (us / unit).toFixed(us % 1000 ? 6 : 3);
}

function markPlayhead(side) {
  if (!state.asset || !state.selection) return;
  const marked = markRangeFromPlayhead({
    side,
    currentUs: currentUs(),
    startUs: Math.round(el('start').valueAsNumber * unit),
    endUs: Math.round(el('end').valueAsNumber * unit),
    durationUs: state.asset.duration_us,
  });
  if (marked.error) {
    notice(marked.error, true);
    return;
  }
  if (state.listenUntil !== null) player.pause();
  state.listenUntil = null;
  el('start').value = secondsField(marked.startUs);
  el('end').value = secondsField(marked.endUs);
  paintSelectionRange();
  paintCutEstimate();
}

function paintSelectionRange() {
  const timeline = el('timeline');
  if (!timeline) return;
  let mark = timeline.querySelector('.selection-range');
  if (!mark) {
    mark = document.createElement('div');
    mark.className = 'selection-range';
    mark.setAttribute('aria-hidden', 'true');
    timeline.append(mark);
  }
  const style = state.selection
    ? selectionRangeStyle(
      Math.round(el('start').valueAsNumber * unit),
      Math.round(el('end').valueAsNumber * unit),
      state.asset?.duration_us,
    )
    : null;
  mark.hidden = !style;
  if (!style) return;
  mark.style.left = `${style.leftPct}%`;
  mark.style.width = `${style.widthPct}%`;
}

function editRange() {
  const start = el('start').valueAsNumber;
  const end = el('end').valueAsNumber;
  const startUs = Math.round(start * unit);
  const endUs = Math.round(end * unit);
  if (!(startUs >= 0 && startUs < endUs && endUs <= state.asset.duration_us)) throw new Error('请填写视频范围内有效的起止时间');
  return [startUs, endUs];
}

function paintCutEstimate() {
  const node = el('cut-estimate');
  if (!node) return;
  if (!state.asset || !state.selection || !state.plan) {
    node.textContent = '';
    node.hidden = true;
    return;
  }
  let startUs;
  let endUs;
  try {
    [startUs, endUs] = editRange();
  } catch {
    node.textContent = '';
    node.hidden = true;
    return;
  }
  try {
    const preview = requestEdit('apply', {
      kind: 'cut', span_id: '', start_us: startUs, end_us: endUs, text: '',
    }, state.spans, state.history);
    const outputUs = preview.plan.output_duration_us;
    const removedUs = Math.max(0, state.plan.output_duration_us - outputUs);
    const text = cutEstimateText({
      outputLabel: time(outputUs),
      removedLabel: time(removedUs),
    });
    node.textContent = text;
    node.hidden = !text;
  } catch {
    node.textContent = '';
    node.hidden = true;
  }
}

function listen(start, end) {
  el('preview').checked = false;
  player.currentTime = start / unit;
  state.listenUntil = end / unit;
  player.play().catch(error => notice(error.message, true));
}

function renderTimeline(plan) {
  pointerLabel = '';
  focusLabel = '';
  const timeline = el('timeline');
  timeline.replaceChildren();
  const parts = [...plan.kept, ...plan.deleted.map(cut => ({ ...cut, removed: true }))];
  for (const part of parts.sort((a, b) => a.start_us - b.start_us)) {
    const bar = element('span', part.removed ? 'removed' : '', '');
    const label = `${part.removed ? '剪除' : '保留'} ${time(part.start_us)} – ${time(part.end_us)}`;
    bar.style.flexGrow = String(part.end_us - part.start_us);
    bar.tabIndex = 0;
    bar.setAttribute('role', 'button');
    bar.title = `${label}（点击按位置跳转）`;
    bar.setAttribute('aria-label', `${label}（点击按位置跳转）`);
    const seekTo = us => {
      if (!state.asset) return;
      state.listenUntil = null;
      player.currentTime = us / unit;
      placePlayhead();
      paintTimelineStatus();
    };
    bar.addEventListener('click', event => {
      const rect = bar.getBoundingClientRect();
      seekTo(seekUsInBar(part.start_us, part.end_us, event.clientX - rect.left, rect.width));
    });
    bar.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      seekTo(part.start_us);
    });
    bar.addEventListener('mouseenter', () => {
      pointerLabel = label;
      paintTimelineStatus();
    });
    bar.addEventListener('mouseleave', () => {
      pointerLabel = '';
      paintTimelineStatus();
    });
    bar.addEventListener('focus', () => {
      focusLabel = label;
      paintTimelineStatus();
    });
    bar.addEventListener('blur', () => {
      focusLabel = '';
      paintTimelineStatus();
    });
    timeline.append(bar);
  }
  const playhead = document.createElement('div');
  playhead.className = 'playhead';
  playhead.setAttribute('aria-hidden', 'true');
  timeline.append(playhead);
  placePlayhead();
  paintTimelineStatus();
  paintSelectionRange();
}

function updatePlayback() {
  placePlayhead();
  paintTimelineStatus();
  if (!state.plan || player.seeking) return;
  const following = !player.paused || state.listenUntil !== null;
  if (state.listenUntil !== null && player.currentTime >= state.listenUntil) {
    player.pause();
    state.listenUntil = null;
  }
  const now = Math.round(player.currentTime * unit);
  if (el('preview').checked) {
    const jump = skippedPlayheadUs(now, state.plan.deleted, state.asset.duration_us);
    const target = jump ? jump.us / unit : null;
    if (jump && player.currentTime + 0.0005 < target) {
      if (jump.pause) player.pause();
      player.currentTime = target;
      return;
    }
  }
  const span = state.spans.find(item => item.start_us <= now && now < item.end_us);
  const next = rows.get(span?.id)?.button;
  if (next !== activeRow) {
    activeRow?.classList.remove('active');
    next?.classList.add('active');
    activeRow = next;
    if (following && next) next.scrollIntoView({ block: 'nearest' });
  }
}

function showJob(assetId, kind, stage) {
  if (kind !== 'convert' && state.asset?.id !== assetId) return;
  const banner = el('job-banner');
  banner.hidden = false;
  banner.setAttribute('aria-busy', 'true');
  el('job-text').textContent = jobStageText(kind, stage);
  el('job-note').textContent = kind === 'export'
    ? '仍可继续编辑。'
    : kind === 'convert'
      ? '转换在本机完成，完成后会打开 MP4。'
      : '可以先看原视频。';
  const cancel = el('job-cancel');
  if (cancel) {
    cancel.hidden = kind !== 'export';
    cancel.disabled = kind === 'export' && !state.exportJobId;
  }
}

function hideJob() {
  const banner = el('job-banner');
  if (!banner) return;
  banner.hidden = true;
  banner.removeAttribute('aria-busy');
  el('job-text').textContent = '';
  el('job-note').textContent = '';
  const cancel = el('job-cancel');
  if (cancel) cancel.hidden = true;
}

function abandonJobView() {
  exportTicket += 1;
  state.exporting = false;
  hideJob();
  controls();
}

async function waitForJob(id, assetId, kind) {
  try {
    for (;;) {
      let job;
      try {
        job = await request(`/api/jobs/${id}`);
      } catch (error) {
        throw new Error(jobPollError(error));
      }
      if (!job || typeof job.state !== 'string') throw new Error(jobPollError(new Error('无法读取')));
      if (state.asset?.id === assetId) showJob(assetId, kind, job.stage);
      if (job.state === 'done') return job.result;
      if (job.state === 'cancelled') {
        const error = new Error(job.error || '已取消导出。当前剪辑没有改动。');
        error.cancelled = true;
        throw error;
      }
      if (job.state === 'failed') throw new Error(plainMediaError(job.error || '处理未能完成'));
      await new Promise(resolve => setTimeout(resolve, 450));
    }
  } finally {
    if (state.asset?.id === assetId) hideJob();
  }
}

function apply(action, operation) {
  try {
    recalculate(action, operation);
    const review = partialReview(state.spans, state.plan.partial_span_ids);
    notice(editActionNotice({
      action,
      operation,
      reviewMessage: review?.message || '',
      outputDurationLabel: time(state.plan.output_duration_us),
    }));
  } catch (error) {
    notice(error.message, true);
  }
}

el('demo').onclick = () => perform('正在打开样例…', async () => {
  setAsset(await post('/api/demo'), '样例 · 12 秒测试片', '样例已就绪。请选择一行，复听后剪掉，再导出。');
});
el('empty-video').onclick = () => el('demo').click();

function importVideo(file) {
  if (!file) return;
  void perform('正在读取视频…', async () => {
    setAsset(await request('/api/assets', { method: 'POST', body: file }), file.name, '视频已导入。可以导入同源 SRT 或自动转写。');
  });
}

function convertedName(name) {
  const base = String(name || 'converted').replace(/\.[^.]+$/, '');
  return `${base || 'converted'}.mp4`;
}

async function waitForConvertJob(id) {
  try {
    for (;;) {
      let job;
      try {
        job = await request(`/api/jobs/${id}`);
      } catch (error) {
        throw new Error(jobPollError(error));
      }
      if (!job || typeof job.state !== 'string') throw new Error(jobPollError(new Error('无法读取')));
      showJob(null, 'convert', job.stage);
      if (job.state === 'done') return job.result;
      if (job.state === 'failed') throw new Error(plainMediaError(job.error || '转换未能完成'));
      await new Promise(resolve => setTimeout(resolve, 450));
    }
  } finally {
    hideJob();
  }
}

function convertVideo(file) {
  if (!file) return;
  void perform('正在读取待转换视频…', async () => {
    if (!confirmReplaceAsset()) return;
    showJob(null, 'convert', 'convert');
    const { id } = await request('/api/convert', { method: 'POST', body: file });
    const asset = await waitForConvertJob(id);
    const message = asset.converted
      ? '已转换并导入。可以导入同源 SRT 或自动转写。'
      : '视频已导入。可以导入同源 SRT 或自动转写。';
    setAsset(asset, asset.converted ? convertedName(file.name) : file.name, message, { confirmed: true });
  });
}

function importSrt(file) {
  if (!file || !allowReplacingTranscript()) return;
  void perform('正在读取字幕…', async () => {
    const imported = await request(assetPath('srt'), { method: 'POST', body: file });
    const spans = imported.spans;
    replaceSpans(spans);
    notice(srtImportNotice(spans.length, imported.overlaps || 0));
  });
}

function importProject(file) {
  if (!file || !allowReplacingTranscript()) return;
  void perform('正在恢复项目…', async () => {
    if (file.size > 10_000_000) throw new Error('项目文件超过 10 MB');
    let project;
    try {
      project = JSON.parse(await file.text());
    } catch {
      throw new Error('项目文件不是有效的 JSON');
    }
    if (project?.format !== 'transcript-cut' || project.schema_version !== 1) {
      throw new Error('项目文件格式或版本不受支持');
    }
    if (project.source?.sha256 !== state.asset.sha256 || project.source?.duration_us !== state.asset.duration_us) {
      throw new Error(restoreStatus({ matched: false }));
    }
    writeSuggestionRules(project.rules);
    const edit = requestEdit('plan', null, project.spans, project.history);
    state.spans = project.spans;
    state.selection = null;
    acceptEdit(edit);
    showSelection();
    notice(restoreStatus({ matched: true, cursor: state.history.cursor }));
  });
}

function importByKind(kind, file) {
  if (kind === 'video') importVideo(file);
  else if (kind === 'srt') importSrt(file);
  else importProject(file);
}

el('video-file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  importVideo(file);
};
el('convert-file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  convertVideo(file);
};
el('srt-file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  importSrt(file);
};
el('save-project').onclick = () => {
  const project = {
    format: 'transcript-cut',
    schema_version: 1,
    source: { sha256: state.asset.sha256, duration_us: state.asset.duration_us },
    spans: state.spans,
    history: state.history,
    rules: state.rules,
  };
  const address = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = '文字剪视频.transcript-cut.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 30_000);
  notice('项目文件已生成。恢复时请先导入同一个原视频。');
};
for (const id of ['pause-threshold', 'pause-padding', 'filler-words']) {
  el(id).addEventListener('change', () => {
    try {
      applySuggestionRulesFromForm();
    } catch (error) {
      notice(error.message, true);
    }
  });
}
el('suggestion-rules').addEventListener('submit', event => event.preventDefault());
el('accept-suggestions').onclick = () => {
  try {
    acceptListedSuggestions();
  } catch (error) {
    notice(error.message, true);
  }
};
writeSuggestionRules(defaultSuggestionRules());
el('project-file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  importProject(file);
};

let dragDepth = 0;

function fileDrag(event) {
  const types = [...(event.dataTransfer?.types || [])];
  return types.includes('Files') || (event.dataTransfer?.files?.length || 0) > 0;
}

function hideDropOverlay() {
  dragDepth = 0;
  el('drop-overlay').hidden = true;
}

function blockModalDrag(event) {
  if (!anyDialogOpen()) return false;
  hideDropOverlay();
  if (event?.dataTransfer) event.dataTransfer.dropEffect = 'none';
  return true;
}

window.addEventListener('dragenter', event => {
  if (!fileDrag(event)) return;
  event.preventDefault();
  if (blockModalDrag(event)) return;
  dragDepth += 1;
  el('drop-overlay').hidden = false;
});
window.addEventListener('dragover', event => {
  if (!fileDrag(event)) return;
  event.preventDefault();
  if (blockModalDrag(event)) return;
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', () => {
  if (dragDepth === 0) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el('drop-overlay').hidden = true;
});
window.addEventListener('drop', event => {
  if (!fileDrag(event)) return;
  event.preventDefault();
  hideDropOverlay();
  if (blockModalDrag(event)) return;
  const dropped = classifyDrop(event.dataTransfer?.files);
  if (dropped.error) {
    notice(dropped.error, true);
    return;
  }
  if (state.busy) {
    notice('请等待当前操作完成。', true);
    return;
  }
  if (dropped.kind !== 'video' && !state.asset) {
    notice('请先导入 MP4，再拖入字幕或项目。', true);
    return;
  }
  importByKind(dropped.kind, dropped.file);
});
el('transcribe').onclick = () => {
  if (!allowReplacingTranscript()) return;
  const assetId = state.asset.id;
  void perform('', async () => {
    showJob(assetId, 'transcribe', 'transcribe');
    try {
      const { id } = await post(assetPath('transcribe'), { language: el('language').value });
      const { spans } = await waitForJob(id, assetId, 'transcribe');
      if (state.asset?.id !== assetId) return;
      replaceSpans(spans);
      notice(`转写完成，共 ${spans.length} 个句段。请复听后确认切点。`);
    } finally {
      if (state.asset?.id === assetId) hideJob();
    }
  });
};
el('undo').onclick = () => apply('undo');
el('redo').onclick = () => apply('redo');
el('listen').onclick = () => {
  try { listen(...editRange()); } catch (error) { notice(error.message, true); }
};
el('mark-start').onclick = () => markPlayhead('start');
el('mark-end').onclick = () => markPlayhead('end');
for (const id of ['start', 'end']) el(id).addEventListener('input', () => {
  paintSelectionRange();
  paintCutEstimate();
});
el('remove').onclick = () => {
  try {
    const [start_us, end_us] = editRange();
    if (cutAlreadyRemoved(state.plan?.deleted, start_us, end_us)) {
      notice(redundantCutNotice);
      return;
    }
    apply('apply', { kind: 'cut', span_id: '', start_us, end_us, text: '' });
  } catch (error) { notice(error.message, true); }
};
el('correct').onclick = () => {
  el('correction-text').value = rows.get(state.selection.span.id).text;
  el('correction').returnValue = '';
  el('correction').showModal();
};
el('correction').addEventListener('close', event => {
  if (event.target.returnValue !== 'save') return;
  apply('apply', { kind: 'correct', span_id: state.selection.span.id, start_us: 0, end_us: 0, text: el('correction-text').value });
});
el('preview').onchange = () => {
  state.listenUntil = null;
  if (el('preview').checked) updatePlayback();
};
for (const event of ['timeupdate', 'seeked', 'playing']) player.addEventListener(event, updatePlayback);
player.addEventListener('error', () => notice('浏览器无法播放这段视频，请尝试 Chrome 或 Edge。', true));
if (player.requestVideoFrameCallback) {
  const onFrame = () => { updatePlayback(); player.requestVideoFrameCallback(onFrame); };
  player.requestVideoFrameCallback(onFrame);
}

function anyDialogOpen() {
  return [...document.querySelectorAll('dialog')].some(dialog => dialog.open);
}

function renderShortcutHelp() {
  const list = el('shortcuts-list');
  if (!list) return;
  list.replaceChildren();
  for (const group of shortcutHelp) {
    const section = document.createElement('section');
    section.className = 'shortcut-group';
    const heading = document.createElement('h3');
    heading.textContent = group.title;
    section.append(heading);
    for (const row of group.rows) {
      const line = document.createElement('div');
      line.className = 'shortcut-row';
      const keys = document.createElement('span');
      keys.className = 'shortcut-keys';
      row.keys.forEach((key, index) => {
        if (index > 0) keys.append(document.createTextNode('/'));
        const keycap = document.createElement('kbd');
        keycap.textContent = key;
        keys.append(keycap);
      });
      const label = document.createElement('span');
      label.textContent = row.label;
      line.append(keys, label);
      section.append(line);
    }
    list.append(section);
  }
}

let shortcutHelpFocus = null;

function openShortcutHelp() {
  const dialog = el('shortcuts-dialog');
  if (!dialog || anyDialogOpen()) return;
  const active = document.activeElement;
  shortcutHelpFocus = active instanceof HTMLElement && active !== document.body
    ? active
    : el('shortcuts-help');
  dialog.showModal();
  dialog.scrollTop = 0;
  el('shortcuts-list').scrollTop = 0;
}

renderShortcutHelp();
el('shortcuts-help').onclick = () => openShortcutHelp();
el('shortcuts-dialog').addEventListener('close', () => {
  const target = shortcutHelpFocus;
  shortcutHelpFocus = null;
  if (target?.isConnected) target.focus();
});

window.addEventListener('keydown', event => {
  const action = matchShortcut(event, { isDialogOpen: anyDialogOpen() });
  if (!action) return;

  switch (action) {
    case 'help': {
      event.preventDefault();
      openShortcutHelp();
      break;
    }
    case 'play-pause': {
      if (state.asset) {
        event.preventDefault();
        state.listenUntil = null;
        if (player.paused) {
          player.play().catch(error => notice(error.message, true));
        } else {
          player.pause();
        }
      }
      break;
    }
    case 'undo': {
      if (state.asset && !state.busy && state.history.cursor > 0) {
        event.preventDefault();
        apply('undo');
      }
      break;
    }
    case 'redo': {
      if (state.asset && !state.busy && state.history.cursor < state.history.operations.length) {
        event.preventDefault();
        apply('redo');
      }
      break;
    }
    case 'step-back': {
      if (state.asset) {
        event.preventDefault();
        state.listenUntil = null;
        player.currentTime = Math.max(0, player.currentTime - 1);
      }
      break;
    }
    case 'step-forward': {
      if (state.asset) {
        event.preventDefault();
        state.listenUntil = null;
        const maxTime = state.asset.duration_us / unit;
        player.currentTime = Math.min(maxTime, player.currentTime + 1);
      }
      break;
    }
    case 'mark-start':
    case 'mark-end': {
      if (state.selection && !state.busy) {
        event.preventDefault();
        markPlayhead(action === 'mark-start' ? 'start' : 'end');
      }
      break;
    }
    case 'cut': {
      if (state.selection && !state.busy) {
        event.preventDefault();
        el('remove').click();
      }
      break;
    }
    case 'select-prev':
    case 'extend-prev':
    case 'select-next':
    case 'extend-next': {
      if (state.spans.length && !state.busy) {
        event.preventDefault();
        const extend = action.startsWith('extend');
        const isNext = action.endsWith('next');
        let targetIndex = 0;
        if (state.selection) {
          const currentAnchor = state.selection.span?.id || state.selection.anchor;
          const currentIndex = state.spans.findIndex(item => item.id === currentAnchor);
          targetIndex = isNext
            ? Math.min(state.spans.length - 1, currentIndex + 1)
            : Math.max(0, currentIndex - 1);
        } else {
          targetIndex = isNext ? 0 : state.spans.length - 1;
        }
        const targetSpan = state.spans[targetIndex];
        if (targetSpan) {
          selectSpan(targetSpan, extend);
          rows.get(targetSpan.id)?.button?.scrollIntoView({ block: 'nearest' });
        }
      }
      break;
    }
    case 'escape': {
      if (state.selection) {
        event.preventDefault();
        state.selection = null;
        showSelection();
      }
      break;
    }
  }
});

el('transcript-query').addEventListener('input', () => {
  searchQuery = el('transcript-query').value;
  searchCursor = 0;
  applyTranscriptSearch({ reveal: true });
});
el('transcript-query').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  moveSearch(event.shiftKey ? -1 : 1);
});
el('transcript-prev').onclick = () => moveSearch(-1);
el('transcript-next').onclick = () => moveSearch(1);

el('job-cancel').onclick = async () => {
  const id = state.exportJobId;
  if (!id) return;
  el('job-cancel').disabled = true;
  try {
    await post(`/api/jobs/${id}/cancel`);
  } catch (error) {
    notice(readableError(error), true);
    el('job-cancel').disabled = false;
  }
};

el('export').onclick = async () => {
  const assetId = state.asset.id;
  const revision = state.revision;
  const ticket = ++exportTicket;
  const path = assetPath('export');
  state.exporting = true;
  state.exportJobId = '';
  controls();
  showJob(assetId, 'export', 'check');
  try {
    const { id } = await post(path, { spans: state.spans, history: state.history });
    state.exportJobId = id;
    el('job-cancel').disabled = false;
    const finished = await waitForJob(id, assetId, 'export');
    if (state.asset?.id !== assetId) return;
    const label = element('span', '', `${revision === state.revision ? '成片' : '上一版成片'} · ${time(finished.duration_us)}`);
    label.id = 'export-version';
    const links = [['cut.mp4', '下载 MP4'], ['captions.srt', '下载 SRT']].map(([file, text]) => {
      const anchor = element('a', '', text);
      anchor.href = `/api/jobs/${id}/${file}`;
      anchor.download = file;
      return anchor;
    });
    const note = element('p', 'export-note', exportFinishedText());
    note.id = 'export-note';
    el('downloads').replaceChildren(label, ...links, note);
    el('downloads').hidden = false;
  } catch (error) {
    if (state.asset?.id === assetId) notice(error.cancelled ? error.message : readableError(error), !error.cancelled);
  } finally {
    if (ticket === exportTicket) {
      state.exporting = false;
      state.exportJobId = '';
      hideJob();
      controls();
    }
  }
};

request('/api/config').then(config => {
  state.whisper = config.whisper;
  el('transcribe-help').textContent = state.whisper ? '' : '未配置本地模型，可导入 SRT';
  controls();
}).catch(error => notice(error.message, true));

window.addEventListener('beforeunload', event => {
  if (!leavePromptNeeded(editIsDirty())) return;
  event.preventDefault();
  event.returnValue = '';
});

const saveButton = el('save-project');
const saveProject = saveButton.onclick;
saveButton.onclick = event => {
  try {
    saveProject.call(saveButton, event);
  } catch (error) {
    const message = error instanceof Error && error.message
      ? error.message
      : '项目文件未能生成，当前编辑仍未保存。';
    notice(message, true);
    return;
  }
  if (saveNoticeClearsDirty(el('status').textContent, el('status').classList.contains('error'))) markClean();
};
