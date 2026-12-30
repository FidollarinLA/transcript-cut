import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutAlreadyRemoved, redundantCutNotice } from '../web/redundant-cut.js';

test('完全落在已剪区间里的再剪不算新操作', () => {
  const deleted = [{ start_us: 260_000, end_us: 1_800_000 }];
  assert.equal(cutAlreadyRemoved(deleted, 1_000_000, 1_200_000), true);
  assert.equal(cutAlreadyRemoved(deleted, 260_000, 1_800_000), true);
  assert.equal(cutAlreadyRemoved(deleted, 1_000_000, 2_000_000), false);
  assert.equal(cutAlreadyRemoved(deleted, 0, 500_000), false);
  assert.equal(cutAlreadyRemoved([], 1_000_000, 1_200_000), false);
  assert.equal(redundantCutNotice, '这段已经剪掉，成片时长不变。');
});
