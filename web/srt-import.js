export function overlappingCueCount(spans) {
  const ordered = [...(spans || [])].sort((a, b) => a.start_us - b.start_us || a.end_us - b.end_us);
  const hit = new Set();
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = i + 1; j < ordered.length; j += 1) {
      if (ordered[j].start_us >= ordered[i].end_us) break;
      hit.add(i);
      hit.add(j);
    }
  }
  return hit.size;
}

export function srtImportNotice(count, overlaps) {
  const base = `已导入 ${count} 个句段。`;
  return overlaps > 0 ? `${base}其中 ${overlaps} 句时间互相重叠，请核对。` : base;
}
