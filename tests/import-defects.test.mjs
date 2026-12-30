import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

async function startServer(t) {
  const service = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const exit = once(service, 'exit');
  t.after(async () => {
    service.kill();
    await exit;
  });
  const [startup] = await Promise.race([
    once(service.stdout, 'data'),
    exit.then(([code]) => { throw new Error(`服务器启动失败 ${code}`); }),
  ]);
  return startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
}

test('坏 MP4 和转换入口都只返回中文原因', { timeout: 30_000 }, async t => {
  const base = await startServer(t);
  const broken = Buffer.from('not a video');
  const imported = await fetch(`${base}/api/assets`, { method: 'POST', body: broken });
  const importedBody = await imported.json();
  assert.equal(imported.status, 400);
  assert.equal(importedBody.error, '无法读取这个视频。请确认文件完整，或改用「转换并导入」。');
  assert.doesNotMatch(importedBody.error, /\/tmp\/|moov|Invalid data/i);

  const converted = await fetch(`${base}/api/convert`, { method: 'POST', body: broken });
  const { id } = await converted.json();
  assert.equal(converted.status, 202);
  let job;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    job = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (job.state !== 'running') break;
    await delay(100);
  }
  assert.equal(job.state, 'failed');
  assert.match(job.error, /无法读取这个视频|媒体处理未能完成/);
  assert.doesNotMatch(job.error, /\/tmp\/|moov|Invalid data|incoming\.bin/i);
});

test('空字幕和重叠字幕的接口说明', { timeout: 30_000 }, async t => {
  const base = await startServer(t);
  const demo = await (await fetch(`${base}/api/demo`, { method: 'POST' })).json();
  const empty = await fetch(`${base}/api/assets/${demo.id}/srt`, { method: 'POST', body: '' });
  const emptyBody = await empty.json();
  assert.equal(empty.status, 400);
  assert.match(emptyBody.error, /这份字幕是空的/);
  assert.doesNotMatch(emptyBody.error, /人声/);

  const overlap = [
    '1',
    '00:00:01,000 --> 00:00:04,000',
    '第一句',
    '',
    '2',
    '00:00:03,000 --> 00:00:06,000',
    '第二句',
    '',
  ].join('\n');
  const imported = await (await fetch(`${base}/api/assets/${demo.id}/srt`, { method: 'POST', body: overlap })).json();
  assert.equal(imported.spans.length, 2);
  assert.equal(imported.overlaps, 2);
});

test('取消导出停掉编码并删掉半成品', { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-cancel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'slow.mp4');
  const made = spawnSync(process.env.FFMPEG_BIN || 'ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=8',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-movflags', '+faststart', source,
  ], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr || '无法生成测试片');

  const base = await startServer(t);
  const asset = await (await fetch(`${base}/api/assets`, { method: 'POST', body: await readFile(source) })).json();
  const spans = [{ id: 'span-1', start_us: 0, end_us: 1_000_000, text: '开头' }];
  const history = {
    cursor: 1,
    operations: [{ kind: 'cut', span_id: '', start_us: 2_000_000, end_us: 3_000_000, text: '' }],
  };
  const started = await fetch(`${base}/api/assets/${asset.id}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spans, history }),
  });
  const { id } = await started.json();
  assert.equal(started.status, 202);

  let running = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const job = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (job.state === 'running') {
      running = true;
      break;
    }
    await delay(50);
  }
  assert.equal(running, true, '导出在取消前已经结束');
  const cancelled = await fetch(`${base}/api/jobs/${id}/cancel`, { method: 'POST' });
  const cancelledBody = await cancelled.json();
  assert.equal(cancelled.status, 200);
  assert.equal(cancelledBody.state, 'cancelled');
  assert.match(cancelledBody.error, /已取消导出/);

  let job = cancelledBody;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    job = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (job.state !== 'running') break;
    await delay(50);
  }
  assert.equal(job.state, 'cancelled');
  assert.equal((await fetch(`${base}/api/jobs/${id}/cut.mp4`)).status, 404);
  const media = await fetch(base + asset.media_url);
  assert.equal(media.status, 200);
  assert.ok((await media.arrayBuffer()).byteLength > 0);

  const retry = await fetch(`${base}/api/assets/${asset.id}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spans, history }),
  });
  const retryJob = await retry.json();
  assert.equal(retry.status, 202);
  let done;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    done = await (await fetch(`${base}/api/jobs/${retryJob.id}`)).json();
    if (done.state !== 'running') break;
    await delay(150);
  }
  assert.equal(done.state, 'done', JSON.stringify(done));
  assert.equal((await fetch(`${base}/api/jobs/${retryJob.id}/cut.mp4`)).status, 200);
  assert.ok((await stat(source)).size > 0);
});
