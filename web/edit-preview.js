export function cutEstimateText({ outputLabel, removedLabel } = {}) {
  const output = String(outputLabel ?? '').trim();
  const removed = String(removedLabel ?? '').trim();
  if (!output) return '';
  if (!removed || removed === '00:00.000') return `若剪掉，成片仍约 ${output}`;
  return `若剪掉，成片约 ${output}，少 ${removed}`;
}

export function exportFinishedText() {
  return '导出完成。导出成片不等于保存项目。';
}

export function skippedPlayheadUs(currentUs, cuts, durationUs) {
  if (!Number.isFinite(currentUs) || !Number.isFinite(durationUs)) return null;
  const cut = (Array.isArray(cuts) ? cuts : []).find(item =>
    item
    && Number.isFinite(item.start_us)
    && Number.isFinite(item.end_us)
    && item.start_us <= currentUs
    && currentUs < item.end_us);
  if (!cut) return null;
  return { us: cut.end_us, pause: cut.end_us >= durationUs };
}
