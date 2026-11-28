export function cutVisibleText({ ranges, removedLabel } = {}) {
  const list = Array.isArray(ranges)
    ? ranges.map(item => String(item).trim()).filter(Boolean)
    : [];
  const removed = String(removedLabel ?? '').trim();
  if (!list.length || !removed || removed === '00:00.000') return '';
  return `已剪掉 ${list.join('，')}，成片少了 ${removed}`;
}
