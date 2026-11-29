import assert from 'node:assert/strict';
import test from 'node:test';
import { stepHit, transcriptHitIndexes, transcriptSearchLabel } from '../web/transcript-search.js';

const sample = [
  { text: '今天我们来演示如何用文字剪视频。' },
  { text: '呃。' },
  { text: '打开样例，点击这一行定位。' },
  { text: '打开样例，点击这一行定位。' },
  { text: '剪好后，导出成片和字幕。' },
];

test('搜索原句只返回包含该句的行', () => {
  assert.deepEqual(transcriptHitIndexes(sample, '打开样例'), [2, 3]);
  assert.deepEqual(transcriptHitIndexes(sample, '  呃。 '), [1]);
  assert.deepEqual(transcriptHitIndexes(sample, ''), []);
  assert.deepEqual(transcriptHitIndexes(sample, '   '), []);
  assert.deepEqual(transcriptHitIndexes(sample, '没有这句'), []);
});

test('英文匹配忽略大小写，一行只算一处', () => {
  const lines = [{ text: 'Open the sample' }, { text: 'OPEN the sample again' }, { text: '别的' }];
  assert.deepEqual(transcriptHitIndexes(lines, 'open'), [0, 1]);
  assert.deepEqual(transcriptHitIndexes([{ text: '打开样例打开样例' }], '打开样例'), [0]);
});

test('上一处和下一处在命中之间循环', () => {
  assert.equal(stepHit(2, 0, 1), 1);
  assert.equal(stepHit(2, 1, 1), 0);
  assert.equal(stepHit(2, 0, -1), 1);
  assert.equal(stepHit(2, 1, -1), 0);
  assert.equal(stepHit(0, 0, 1), -1);
});

test('计数只说明第几处，没有匹配时不假装有结果', () => {
  assert.equal(transcriptSearchLabel(2, 0), '1 / 2');
  assert.equal(transcriptSearchLabel(2, 1), '2 / 2');
  assert.equal(transcriptSearchLabel(0, 0), '没有匹配');
});
