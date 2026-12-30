import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainMediaError } from '../web/media-error.js';

test('坏文件的 FFmpeg 原文和临时路径改成中文', () => {
  const raw = '[mov,mp4,m4a,3gp,3g2,mj2 @ 0x55716be3c6c0] moov atom not found /tmp/transcript-cut-abc/source.mp4: Invalid data found when processing input';
  const text = plainMediaError(raw);
  assert.equal(text, '无法读取这个视频。请确认文件完整，或改用「转换并导入」。');
  assert.doesNotMatch(text, /tmp|moov|Invalid data|0x/i);
});

test('已经是中文的媒体说明保持原样', () => {
  assert.equal(
    plainMediaError('请选择一条 H.264 视频轨和一条 AAC 音频轨的 MP4'),
    '请选择一条 H.264 视频轨和一条 AAC 音频轨的 MP4',
  );
  assert.equal(plainMediaError('转换需要一条音轨'), '转换需要一条音轨');
});

test('其它英文媒体失败也不露出路径', () => {
  const text = plainMediaError('Error muxing /tmp/transcript-cut-abc/encoding.mp4');
  assert.match(text, /改用「转换并导入」/);
  assert.doesNotMatch(text, /tmp|muxing/i);
});
