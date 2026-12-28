export const defaultFillerWords = [
  '嗯', '呃', '额', '啊', '哦', '噢', '嘛', '那个', '就是', '就是说', '然后', '这个',
  '对', '对对对', '所以说', '怎么说', 'em', 'um', 'uh', 'ah', 'er', 'hmm', 'well',
  'like', 'you know', 'i mean', 'so', 'right', 'okay',
];

export function defaultSuggestionRules() {
  return {
    pause_threshold_us: 1_800_000,
    padding_us: 250_000,
    fillers: [...defaultFillerWords],
  };
}

export function rulesFromFields({ pauseSeconds, paddingSeconds, fillerText }) {
  if (!Number.isFinite(pauseSeconds) || pauseSeconds < 0) throw new Error('停顿阈值不能为负数');
  if (!Number.isFinite(paddingSeconds) || paddingSeconds < 0) throw new Error('留白不能为负数');
  const fillers = String(fillerText ?? '')
    .split(/\r?\n/)
    .map(word => word.trim())
    .filter(Boolean);
  return {
    pause_threshold_us: Math.round(pauseSeconds * 1_000_000),
    padding_us: Math.round(paddingSeconds * 1_000_000),
    fillers,
  };
}

export function fieldsFromRules(rules) {
  const value = rules?.pause_threshold_us == null ? defaultSuggestionRules() : rules;
  const seconds = us => String(Math.round(Number(us)) / 1_000_000);
  return {
    pauseSeconds: seconds(value.pause_threshold_us),
    paddingSeconds: seconds(value.padding_us),
    fillerText: (value.fillers || []).join('\n'),
  };
}

export function acceptListedCuts(suggestions) {
  return {
    kind: 'cuts',
    span_id: '',
    start_us: 0,
    end_us: 0,
    text: '',
    cuts: suggestions.map(item => ({ start_us: item.start_us, end_us: item.end_us })),
  };
}
