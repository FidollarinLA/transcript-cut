import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutVisibleText } from '../web/cut-visible.js';

test('剪掉一段时写明区间和少掉的时长', () => {
  assert.equal(cutVisibleText({
    ranges: ['00:02.000 – 00:04.000'],
    removedLabel: '00:02.000',
  }), '已剪掉 00:02.000 – 00:04.000，成片少了 00:02.000');
});

test('多段按顺序写在同一句里', () => {
  assert.equal(cutVisibleText({
    ranges: ['00:02.000 – 00:04.000', '00:10.000 – 00:11.000'],
    removedLabel: '00:03.000',
  }), '已剪掉 00:02.000 – 00:04.000，00:10.000 – 00:11.000，成片少了 00:03.000');
});

test('没有剪除或时长为零时不显示', () => {
  assert.equal(cutVisibleText({ ranges: [], removedLabel: '00:02.000' }), '');
  assert.equal(cutVisibleText({ ranges: ['00:02.000 – 00:04.000'], removedLabel: '00:00.000' }), '');
  assert.equal(cutVisibleText({ ranges: ['  '], removedLabel: '00:02.000' }), '');
  assert.equal(cutVisibleText(), '');
});
