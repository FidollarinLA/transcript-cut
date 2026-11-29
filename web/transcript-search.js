export function transcriptHitIndexes(lines, query) {
  const needle = String(query ?? '').trim().toLocaleLowerCase();
  if (!needle) return [];
  const indexes = [];
  (Array.isArray(lines) ? lines : []).forEach((line, index) => {
    const text = String(line?.text ?? '').toLocaleLowerCase();
    if (text.includes(needle)) indexes.push(index);
  });
  return indexes;
}

export function stepHit(count, current, direction) {
  if (!Number.isInteger(count) || count < 1) return -1;
  const dir = direction < 0 ? -1 : 1;
  const base = Number.isInteger(current) ? current : 0;
  return (base + dir + count * 2) % count;
}

export function transcriptSearchLabel(count, current) {
  if (!Number.isInteger(count) || count < 1) return '没有匹配';
  const shown = Number.isInteger(current) && current >= 0 && current < count ? current + 1 : 1;
  return `${shown} / ${count}`;
}
