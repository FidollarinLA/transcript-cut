import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSrt } from '../server/media.mjs';
import { overlappingCueCount, srtImportNotice } from '../web/srt-import.js';

test('空字幕说明文件是空的', () => {
  assert.throws(() => parseSrt('', 1_000_000), /这份字幕是空的/);
  assert.throws(() => parseSrt('\n\n', 1_000_000), /这份字幕是空的/);
  assert.throws(() => parseSrt('   \n', 1_000_000), /这份字幕是空的/);
});

test('重叠句段仍可导入，并数出互相重叠的句数', () => {
  const input = [
    '1',
    '00:00:01,000 --> 00:00:04,000',
    '第一句',
    '',
    '2',
    '00:00:03,000 --> 00:00:06,000',
    '第二句',
    '',
  ].join('\n');
  const spans = parseSrt(input, 10_000_000);
  assert.equal(spans.length, 2);
  assert.equal(overlappingCueCount(spans), 2);
  assert.equal(srtImportNotice(spans.length, 2), '已导入 2 个句段。其中 2 句时间互相重叠，请核对。');
  assert.equal(overlappingCueCount([spans[0]]), 0);
  assert.equal(srtImportNotice(1, 0), '已导入 1 个句段。');
});
