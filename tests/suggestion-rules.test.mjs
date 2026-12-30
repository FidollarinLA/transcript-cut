import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptListedCuts,
  defaultSuggestionRules,
  fieldsFromRules,
  rulesFromFields,
} from '../web/suggestion-rules.js';

test('默认规则是 1.8 秒停顿和 0.25 秒留白', () => {
  const rules = defaultSuggestionRules();
  assert.equal(rules.pause_threshold_us, 1_800_000);
  assert.equal(rules.padding_us, 250_000);
  assert.equal(rules.fillers.includes('呃'), true);
  assert.equal(rules.fillers.includes('you know'), true);
  const fields = fieldsFromRules(null);
  assert.equal(fields.pauseSeconds, '1.8');
  assert.equal(fields.paddingSeconds, '0.25');
  assert.match(fields.fillerText, /^嗯\n呃/);
});

test('表单换算回微秒，空行不进词表', () => {
  const rules = rulesFromFields({ pauseSeconds: 3, paddingSeconds: 0.1, fillerText: '嗯\n\n  那个  \n' });
  assert.deepEqual(rules, {
    pause_threshold_us: 3_000_000,
    padding_us: 100_000,
    fillers: ['嗯', '那个'],
  });
  assert.throws(() => rulesFromFields({ pauseSeconds: -1, paddingSeconds: 0, fillerText: '' }), /停顿阈值/);
  assert.throws(() => rulesFromFields({ pauseSeconds: 1, paddingSeconds: -0.1, fillerText: '' }), /留白/);
});

test('采纳当前列表收成一步剪除', () => {
  const operation = acceptListedCuts([
    { start_us: 100, end_us: 200 },
    { start_us: 400, end_us: 500 },
  ]);
  assert.equal(operation.kind, 'cuts');
  assert.deepEqual(operation.cuts, [
    { start_us: 100, end_us: 200 },
    { start_us: 400, end_us: 500 },
  ]);
});
