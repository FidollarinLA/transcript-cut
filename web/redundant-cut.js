export function cutAlreadyRemoved(deleted, startUs, endUs) {
  return Array.isArray(deleted) && deleted.some(cut => cut.start_us <= startUs && endUs <= cut.end_us);
}

export const redundantCutNotice = '这段已经剪掉，成片时长不变。';
