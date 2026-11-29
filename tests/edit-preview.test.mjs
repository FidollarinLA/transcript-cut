import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutEstimateText, exportFinishedText, skippedPlayheadUs } from '../web/edit-preview.js';

test('剪前估算写出成片时长和少掉的时长', () => {
  assert.equal(cutEstimateText({
    outputLabel: '00:10.000',
    removedLabel: '00:02.000',
  }), '若剪掉，成片约 00:10.000，少 00:02.000');
  assert.equal(cutEstimateText({
    outputLabel: '00:10.000',
    removedLabel: '00:00.000',
  }), '若剪掉，成片仍约 00:10.000');
  assert.equal(cutEstimateText(), '');
});

test('导出完成说明这不是保存项目', () => {
  const text = exportFinishedText();
  assert.match(text, /导出完成/);
  assert.match(text, /不等于保存项目/);
});

test('跳过剪除段时，落在半开剪除区间内就跳到段尾', () => {
  const cuts = [{ start_us: 2_000_000, end_us: 4_000_000 }];
  assert.deepEqual(skippedPlayheadUs(2_000_000, cuts, 12_000_000), { us: 4_000_000, pause: false });
  assert.deepEqual(skippedPlayheadUs(3_999_999, cuts, 12_000_000), { us: 4_000_000, pause: false });
  assert.equal(skippedPlayheadUs(4_000_000, cuts, 12_000_000), null);
  assert.equal(skippedPlayheadUs(1_000_000, cuts, 12_000_000), null);
  assert.deepEqual(
    skippedPlayheadUs(11_000_000, [{ start_us: 10_000_000, end_us: 12_000_000 }], 12_000_000),
    { us: 12_000_000, pause: true },
  );
});
