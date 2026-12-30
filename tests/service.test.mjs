import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { convertToEditorMp4, exportVideo, isVariableFrameRate, probe, probeFrameTimes, run, validateVideoFrames } from '../server/media.mjs';
import { appendTrackDurationTip, time } from '../web/status-tip.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('本机 API 导入、对照原始媒体、导出 MP4/SRT 并重试', { timeout: 90_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-test-'));
  const service = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const exit = once(service, 'exit');
  t.after(async () => {
    service.kill();
    await exit;
    await rm(dir, { recursive: true, force: true });
  });
  const [startup] = await Promise.race([
    once(service.stdout, 'data'),
    exit.then(([code]) => { throw new Error(`服务器启动失败 ${code}`); }),
  ]);
  const base = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  async function post(path, body, status) {
    const response = await fetch(base + path, { method: 'POST', body });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  async function waitJob(id) {
    for (let attempts = 0; attempts < 400; attempts++) {
      const status = await (await fetch(`${base}/api/jobs/${id}`)).json();
      assert.equal(typeof status.stage, 'string');
      assert.notEqual(status.stage, '');
      if (status.state !== 'running') {
        assert.equal(status.state, 'done', JSON.stringify(status));
        assert.equal(status.progress, 1, JSON.stringify(status));
        return status;
      }
      assert(typeof status.progress === 'number' && status.progress >= 0 && status.progress <= 1);
      assert.match(status.stage, /^(check|encode|write|transcribe|finish)$/);
      await delay(150);
    }
    assert.fail('媒体处理超时');
  }
  const demo = await post('/api/demo', undefined, 201);
  assert.equal(demo.duration_us, 12_000_000);
  const range = await fetch(base + demo.media_url, { headers: { Range: 'bytes=0-31' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 32);
  const original = Buffer.from(await (await fetch(base + demo.media_url)).arrayBuffer());
  assert.equal(demo.sha256, digest(original));
  const asset = await post('/api/assets', original, 201);
  assert.equal(asset.sha256, demo.sha256);
  const { spans } = await post(`/api/assets/${asset.id}/srt`, await readFile('tests/demo.srt'), 200);
  const operations = [2, 9].map((start, i) => ({
    kind: 'cut', span_id: '', start_us: start * 1_000_000,
    end_us: [4, 10][i] * 1_000_000, text: '',
  }));
  const endpoint = `/api/assets/${asset.id}/export`;
  await post(endpoint, JSON.stringify({
    spans, history: { cursor: 1, operations: [{ ...operations[0], start_us: 0, end_us: demo.duration_us }] },
  }), 400);
  const tooShort = await post(endpoint, JSON.stringify({
    spans, history: { cursor: 1, operations: [{ ...operations[0], start_us: 20_000, end_us: demo.duration_us }] },
  }), 400);
  assert.match(tooShort.error, /短于平均一帧/);
  const request = JSON.stringify({ spans, history: { cursor: 2, operations } });
  const { id } = await post(endpoint, request, 202);
  await post(endpoint, request, 400);
  const job = await waitJob(id);
  assert.equal(job.kind, 'export');
  assert.equal(job.stage, 'write');
  assert.equal(job.result.duration_us, 9_000_000);
  const movieURL = `${base}/api/jobs/${id}/cut.mp4`;
  const movie = await fetch(movieURL);
  assert.equal(movie.status, 200);
  const output = join(dir, '输出 成片.mp4');
  await writeFile(output, Buffer.from(await movie.arrayBuffer()));
  const metadata = await probe(output);
  assert(Math.abs(metadata.duration_us - 9_000_000) < 50_000, JSON.stringify(metadata));
  t.diagnostic(`成片实测 ${metadata.duration_us / 1e6}s，计划 9s`);
  const subtitles = await (await fetch(`${base}/api/jobs/${id}/captions.srt`)).text();
  assert.match(subtitles, /00:00:07,000 --> 00:00:09,000/);
  assert.doesNotMatch(subtitles, /呃/);
  const retry = await post(endpoint, request, 202);
  assert.notEqual(retry.id, id);
  await waitJob(retry.id);
  assert.equal((await fetch(movieURL)).status, 200);
  const stillOriginal = await (await fetch(base + asset.media_url)).arrayBuffer();
  assert.equal(digest(Buffer.from(stillOriginal)), digest(original));

  if (process.env.WHISPER_TEST_INPUT && process.env.WHISPER_MODEL) {
    const bytes = await readFile(resolve(process.env.WHISPER_TEST_INPUT));
    const speech = await post('/api/assets', bytes, 201);
    const task = await post(`/api/assets/${speech.id}/transcribe`, JSON.stringify({ language: 'zh' }), 202);
    const { result } = await waitJob(task.id);
    assert(result.spans.length >= 2);
    const expected = new RegExp(process.env.WHISPER_TEST_PATTERN || '視頻|视频');
    assert.match(result.spans.map(s => s.text).join(''), expected);
    t.diagnostic(`本机 Whisper 实际生成 ${result.spans.length} 段中文转写`);
    const [first] = result.spans;
    const edited = await post(`/api/assets/${speech.id}/export`, JSON.stringify({
      spans: result.spans,
      history: { cursor: 1, operations: [{ ...operations[0], start_us: first.start_us, end_us: first.end_us }] },
    }), 202);
    const exported = await waitJob(edited.id);
    assert.equal(exported.result.duration_us, speech.duration_us - first.end_us + first.start_us);
    const realSrt = await (await fetch(`${base}/api/jobs/${edited.id}/captions.srt`)).text();
    assert(!realSrt.includes(first.text));
    const realVideo = await fetch(`${base}/api/jobs/${edited.id}/cut.mp4`);
    assert.equal(realVideo.status, 200);
    const realOutput = join(dir, '中文转写 成片.mp4');
    await writeFile(realOutput, Buffer.from(await realVideo.arrayBuffer()));
    const realMetadata = await probe(realOutput);
    assert(Math.abs(realMetadata.duration_us - exported.result.duration_us) < 50_000);
    t.diagnostic(`中文素材 ${speech.duration_us / 1e6}s，剪除首句 ${(first.end_us - first.start_us) / 1e6}s，成片实测 ${realMetadata.duration_us / 1e6}s`);
  }
});

test('导出保留实际的源画面，切除不同颜色的中段', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-frames-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const source = join(dir, '三色 原片.mp4');
  const cut = join(dir, '两色 成片.mp4');
  await run(ffmpeg, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'color=black:s=160x90:r=30:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6',
    '-vf', "drawbox=c=red:t=fill:enable='lt(t,2)',drawbox=c=white:t=fill:enable='gte(t,2)*lt(t,4)',drawbox=c=blue:t=fill:enable='gte(t,4)'",
    '-af', "volume=5:enable='gte(t,2)*lt(t,4)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source,
  ]);
  await exportVideo(source, { kept: [
    { start_us: 0, end_us: 2_000_000, output_start_us: 0 },
    { start_us: 4_000_000, end_us: 6_000_000, output_start_us: 2_000_000 },
  ], output_duration_us: 4_000_000 }, cut, await probe(source));
  async function luma(file, time) {
    const value = await run(ffmpeg, [
      '-v', 'error', '-ss', String(time), '-i', file, '-an',
      '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-',
      '-frames:v', '1', '-f', 'null', '-',
    ]);
    return Number(value.match(/YAVG=([\d.]+)/)?.[1]);
  }
  const before = await luma(source, 1);
  const removed = await luma(source, 3);
  const after = await luma(source, 5);
  assert(before > 50 && removed > 200 && after < 50);
  assert.equal(await luma(cut, 1), before);
  assert.equal(await luma(cut, 2), after);
  assert.equal(await luma(cut, 3), after);
  async function rms(file, time) {
    const value = await run(ffmpeg, [
      '-v', 'error', '-ss', String(time), '-i', file, '-vn', '-t', '0.2',
      '-af', 'astats=metadata=1:reset=0,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
      '-f', 'null', '-',
    ]);
    return Number(value.match(/RMS_level=(-?[\d.]+)/)?.[1]);
  }
  const quiet = await rms(source, 1);
  const loud = await rms(source, 3);
  assert(loud > quiet + 10);
  assert(Math.abs(await rms(cut, 3) - quiet) <= 2);
  const metadata = await probe(cut);
  assert(Math.abs(metadata.duration_us - 4_000_000) < 35_000, JSON.stringify(metadata));
  t.diagnostic(`30fps 样片切除了指定画面与响声，输出 ${metadata.duration_us / 1e6}s`);
});

test('40 个非整帧保留段的成片误差不累积', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-dense-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';
  const source = join(dir, 'source.mp4');
  const output = join(dir, 'output.mp4');
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=12',
    '-f', 'lavfi', '-i', 'sine=frequency=250:sample_rate=48000:duration=12',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source,
  ]);
  const kept = Array.from({ length: 40 }, (_, i) => ({
    start_us: i * 240_000, end_us: i * 240_000 + 75_000, output_start_us: i * 75_000,
  }));
  await exportVideo(source, { kept, output_duration_us: 3_000_000 }, output, await probe(source));
  const { streams } = JSON.parse(await run(ffprobe, [
    '-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', output,
  ]));
  const durationOf = type => Number(streams.find(stream => stream.codec_type === type)?.duration);
  const video = durationOf('video');
  const audio = durationOf('audio');
  assert(Math.abs(audio - 3) <= 0.024, JSON.stringify(streams));
  assert(Math.abs(video - 3) <= 0.042, JSON.stringify(streams));
  t.diagnostic(`计划 3s，视频 ${video}s，音频 ${audio}s`);
});

test('固定帧率导出保持源片帧间隔', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-cfr-rate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';
  const source = join(dir, 'source.mp4');
  const output = join(dir, 'output.mp4');
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source,
  ]);
  const metadata = await probe(source);
  const frames = await probeFrameTimes(source, metadata.video_index);
  assert.equal(isVariableFrameRate(frames), false);
  await exportVideo(source, {
    kept: [{ start_us: 500_000, end_us: 3_500_000, output_start_us: 0 }],
    output_duration_us: 3_000_000,
  }, output, metadata);
  const rate = JSON.parse(await run(ffprobe, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,nb_frames', '-of', 'json', output,
  ])).streams[0];
  const [num, den] = rate.avg_frame_rate.split('/').map(Number);
  assert(Math.abs(num / den - 25) < 1, JSON.stringify(rate));
  assert(Number(rate.nb_frames) < 100, JSON.stringify(rate));
  t.diagnostic(`固定帧率成片 ${rate.avg_frame_rate}，${rate.nb_frames} 帧`);
});

test('可变帧率停帧区间可以保留，画面铺满该区间', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-vfr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';
  const file = join(dir, 'variable.mp4');
  const output = join(dir, 'edited.mp4');
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=6',
    '-vf', "select='not(between(t,2,3))'", '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
  ]);
  const original = await probe(file);
  const frames = await probeFrameTimes(file, original.video_index);
  const videoEnd = original.video_duration_us ?? original.duration_us;
  const held = [{ start_us: 2_200_000, end_us: 2_400_000, output_start_us: 0 }];
  validateVideoFrames(held, frames, videoEnd);
  const heldOut = join(dir, 'held.mp4');
  await exportVideo(file, { kept: held, output_duration_us: 200_000 }, heldOut, original);
  const heldDur = JSON.parse(await run(ffprobe, [
    '-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', heldOut,
  ]));
  const heldVideo = Number(heldDur.streams.find(stream => stream.codec_type === 'video')?.duration);
  const heldAudio = Number(heldDur.streams.find(stream => stream.codec_type === 'audio')?.duration);
  assert(Math.abs(heldVideo - 0.2) <= 0.042, JSON.stringify(heldDur));
  assert(Math.abs(heldAudio - 0.2) <= 0.024, JSON.stringify(heldDur));
  const kept = [
    { start_us: 0, end_us: 2_000_000, output_start_us: 0 },
    { start_us: 3_040_000, end_us: 6_000_000, output_start_us: 2_000_000 },
  ];
  validateVideoFrames(kept, frames, videoEnd);
  await exportVideo(file, { kept, output_duration_us: 4_960_000 }, output, original);
  const edited = await probe(output);
  assert(Math.abs(edited.duration_us - 4_960_000) < 42_000, JSON.stringify(edited));
  t.diagnostic(`源文件含 1 秒停帧区间，停帧内保留段视频 ${heldVideo}s 音频 ${heldAudio}s，输出 ${edited.duration_us / 1e6}s`);
});

test('保留段在变帧率停帧里结束时，视频轨仍铺满计划时长', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-vfr-hold-end-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';
  const file = join(dir, 'variable.mp4');
  const output = join(dir, 'edited.mp4');
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=6',
    '-vf', "select='not(between(t,2,3))'", '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
  ]);
  const original = await probe(file);
  const frames = await probeFrameTimes(file, original.video_index);
  const kept = [{ start_us: 0, end_us: 2_500_000, output_start_us: 0 }];
  validateVideoFrames(kept, frames, original.video_duration_us ?? original.duration_us);
  await exportVideo(file, { kept, output_duration_us: 2_500_000 }, output, original);
  const { streams } = JSON.parse(await run(ffprobe, [
    '-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', output,
  ]));
  const video = Number(streams.find(stream => stream.codec_type === 'video')?.duration);
  const audio = Number(streams.find(stream => stream.codec_type === 'audio')?.duration);
  assert(Math.abs(video - 2.5) <= 0.042, JSON.stringify(streams));
  assert(Math.abs(audio - 2.5) <= 0.024, JSON.stringify(streams));
  t.diagnostic(`停帧内结束的保留段 视频 ${video}s 音频 ${audio}s`);
});


test('轨道起点不是 0 秒的 MP4 被拒绝并提示转码', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-nonzero-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  // Build an MP4 where the audio track starts at 1 second (non-zero start_time).
  const videoTrack = join(dir, 'video.mp4');
  const audioTrack = join(dir, 'audio.aac');
  const delayed = join(dir, 'delayed.mp4');
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoTrack,
  ]);
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:a', 'aac', audioTrack,
  ]);
  // Offset the audio stream by 1 second using -itsoffset
  await run(ffmpeg, [
    '-v', 'error', '-i', videoTrack, '-itsoffset', '1', '-i', audioTrack,
    '-c', 'copy', '-map', '0:v', '-map', '1:a', delayed,
  ]);
  await assert.rejects(() => probe(delayed), { message: /起点不是 0 秒/ });
  t.diagnostic('轨道起点非零的 MP4 被正确拒绝');
});

test('音视频轨时长不一致时，导出两轨都对齐到计划时长', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-av-mismatch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';

  async function mux(name, videoDuration, audioDuration) {
    const video = join(dir, `${name}-v.mp4`);
    const audio = join(dir, `${name}-a.aac`);
    const file = join(dir, `${name}.mp4`);
    await run(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=160x90:r=25:d=${videoDuration}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video,
    ]);
    await run(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${audioDuration}`,
      '-c:a', 'aac', audio,
    ]);
    await run(ffmpeg, ['-v', 'error', '-i', video, '-i', audio, '-c', 'copy', file]);
    return file;
  }

  async function streamDurations(file) {
    const { format, streams } = JSON.parse(await run(ffprobe, [
      '-v', 'error', '-show_entries', 'format=duration',
      '-show_entries', 'stream=codec_type,duration', '-of', 'json', file,
    ]));
    const durationOf = type => Number(streams.find(stream => stream.codec_type === type)?.duration);
    return { format: Number(format.duration), video: durationOf('video'), audio: durationOf('audio') };
  }

  function assertAligned(actual, planned, info) {
    assert(Math.abs(actual.audio - planned) <= 0.024, JSON.stringify({ actual, planned, info }));
    assert(Math.abs(actual.video - planned) <= 0.042, JSON.stringify({ actual, planned, info }));
  }

  const videoLonger = await mux('video-longer', 6, 4);
  const videoLongerMeta = await probe(videoLonger);
  assert.equal(videoLongerMeta.duration_us, 6_000_000);
  assert.equal(videoLongerMeta.video_duration_us, 6_000_000);
  assert(Math.abs(videoLongerMeta.audio_duration_us - 4_000_000) < 50_000);
  const imported = '视频已导入。可以导入同源 SRT 或自动转写。';
  assert.equal(
    appendTrackDurationTip(imported, videoLongerMeta.video_duration_us, videoLongerMeta.audio_duration_us),
    `${imported}视频轨 ${time(videoLongerMeta.video_duration_us)}，音频轨 ${time(videoLongerMeta.audio_duration_us)}，相差超过 0.1 秒。`,
  );
  assert.equal(appendTrackDurationTip(imported, videoLongerMeta.duration_us, videoLongerMeta.duration_us), imported);
  const videoLongerOut = join(dir, 'video-longer-out.mp4');
  await exportVideo(videoLonger, {
    kept: [
      { start_us: 0, end_us: 2_000_000, output_start_us: 0 },
      { start_us: 3_000_000, end_us: 6_000_000, output_start_us: 2_000_000 },
    ],
    output_duration_us: 5_000_000,
  }, videoLongerOut, videoLongerMeta);
  const videoLongerDur = await streamDurations(videoLongerOut);
  assertAligned(videoLongerDur, 5, 'video-longer');

  const audioLonger = await mux('audio-longer', 4, 6);
  const audioLongerMeta = await probe(audioLonger);
  const sourceDur = await streamDurations(audioLonger);
  assert.equal(audioLongerMeta.video_duration_us, 4_000_000);
  assert(audioLongerMeta.audio_duration_us > 5_900_000);
  assert.equal(audioLongerMeta.duration_us, Math.round(sourceDur.format * 1e6));
  assert(audioLongerMeta.duration_us > audioLongerMeta.video_duration_us);
  assert.equal(
    appendTrackDurationTip(imported, audioLongerMeta.video_duration_us, audioLongerMeta.audio_duration_us),
    `${imported}视频轨 ${time(audioLongerMeta.video_duration_us)}，音频轨 ${time(audioLongerMeta.audio_duration_us)}，相差超过 0.1 秒。`,
  );

  const frames = await probeFrameTimes(audioLonger, audioLongerMeta.video_index);
  assert.throws(() => validateVideoFrames([{ start_us: 4_200_000, end_us: 5_000_000 }], frames, audioLongerMeta.video_duration_us), /没有视频帧/);

  const audioLongerOut = join(dir, 'audio-longer-out.mp4');
  const planUs = audioLongerMeta.duration_us;
  await exportVideo(audioLonger, {
    kept: [{ start_us: 0, end_us: planUs, output_start_us: 0 }],
    output_duration_us: planUs,
  }, audioLongerOut, audioLongerMeta);
  const audioLongerDur = await streamDurations(audioLongerOut);
  assertAligned(audioLongerDur, planUs / 1e6, 'audio-longer');
  t.diagnostic(`视频长于音频成片 视频 ${videoLongerDur.video}s 音频 ${videoLongerDur.audio}s；音频长于视频成片 视频 ${audioLongerDur.video}s 音频 ${audioLongerDur.audio}s，计划 ${planUs / 1e6}s`);
});

test('带旋转元数据的竖屏素材导出后画面正向且无残留旋转', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-rotate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';

  async function makeSource() {
    const file = join(dir, 'source.mp4');
    await run(ffmpeg, [
      '-v', 'error', '-f', 'lavfi',
      '-i', 'color=c=blue:s=320x180:r=25:d=4,drawbox=x=0:y=0:w=80:h=180:color=red:t=fill',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
    ]);
    return file;
  }

  async function withRotation(source, degrees, name) {
    const file = join(dir, `${name}.mp4`);
    // display_rotation is a counter-clockwise input option and writes a Display Matrix.
    await run(ffmpeg, ['-v', 'error', '-display_rotation', String(degrees), '-i', source, '-c', 'copy', file]);
    return file;
  }

  function isRed([r, g, b]) { return r > 150 && b < 80; }
  function isBlue([r, g, b]) { return b > 150 && r < 80; }

  async function sample(file, x, y) {
    const raw = join(dir, `${x}-${y}-${Math.random().toString(16).slice(2)}.rgb`);
    await run(ffmpeg, [
      '-v', 'error', '-y', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw,
    ]);
    const buf = await readFile(raw);
    const meta = await probe(file);
    const i = (y * meta.width + x) * 3;
    return [buf[i], buf[i + 1], buf[i + 2]];
  }

  const source = await makeSource();
  for (const { degrees, expected, top, bottom } of [
    { degrees: 90, expected: 90, top: isBlue, bottom: isRed },
    { degrees: 270, expected: 270, top: isRed, bottom: isBlue },
  ]) {
    const file = await withRotation(source, degrees, `rot-${degrees}`);
    const meta = await probe(file);
    assert.equal(meta.rotation, expected);
    assert.equal(meta.coded_width, 320);
    assert.equal(meta.coded_height, 180);
    assert.equal(meta.width, 180);
    assert.equal(meta.height, 320);
    assert.equal(meta.displayed_width, 180);
    assert.equal(meta.displayed_height, 320);
    assert.equal(meta.duration_us, 4_000_000);

    const output = join(dir, `out-${degrees}.mp4`);
    await exportVideo(file, {
      kept: [
        { start_us: 0, end_us: 1_000_000, output_start_us: 0 },
        { start_us: 2_000_000, end_us: 4_000_000, output_start_us: 1_000_000 },
      ],
      output_duration_us: 3_000_000,
    }, output, meta);
    const edited = await probe(output);
    assert.equal(edited.rotation, 0);
    assert.equal(edited.width, 180);
    assert.equal(edited.height, 320);
    assert.equal(edited.coded_width, 180);
    assert.equal(edited.coded_height, 320);
    assert(Math.abs(edited.duration_us - 3_000_000) < 42_000, JSON.stringify(edited));
    assert(top(await sample(output, 90, 10)), `rotation ${degrees} top should match upright display`);
    assert(bottom(await sample(output, 90, 310)), `rotation ${degrees} bottom should match upright display`);
  }
  t.diagnostic('rotate 90/270 探测到显示尺寸 180x320，导出后画面正向且无残留旋转，成片约 3s');
});

async function flashTimes(file) {
  const txt = await run(process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg', [
    '-v', 'error', '-i', file, '-an',
    '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-',
    '-f', 'null', '-',
  ]);
  const flashes = [];
  let pts = null;
  let inFlash = false;
  for (const line of txt.split('\n')) {
    const stamp = line.match(/pts_time:([0-9.]+)/);
    if (stamp) pts = Number(stamp[1]);
    const yavg = line.match(/YAVG=([0-9.]+)/);
    if (!yavg || pts == null) continue;
    if (!inFlash && Number(yavg[1]) >= 180) {
      flashes.push(pts);
      inFlash = true;
    } else if (inFlash && Number(yavg[1]) < 180) {
      inFlash = false;
    }
  }
  return flashes;
}

async function beepTimes(file, sampleRate) {
  const txt = await run(process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg', [
    '-v', 'error', '-i', file, '-vn',
    '-af', `asetnsamples=${Math.round(sampleRate / 100)},astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
    '-f', 'null', '-',
  ]);
  const beeps = [];
  let pts = null;
  let inBeep = false;
  for (const line of txt.split('\n')) {
    const stamp = line.match(/pts_time:([0-9.]+)/);
    if (stamp) pts = Number(stamp[1]);
    const rms = line.match(/RMS_level=(-?[0-9.]+)/);
    if (!rms || pts == null) continue;
    const loud = Number(rms[1]) > -30;
    if (!inBeep && loud) {
      beeps.push(pts);
      inBeep = true;
    } else if (inBeep && !loud) {
      inBeep = false;
    }
  }
  return beeps;
}

function nearestTime(list, target) {
  return list.reduce((best, value) => Math.abs(value - target) < Math.abs(best - target) ? value : best, list[0]);
}

function mapKeptTime(kept, sourceUs) {
  for (const segment of kept) {
    if (sourceUs >= segment.start_us && sourceUs < segment.end_us) {
      return (segment.output_start_us + (sourceUs - segment.start_us)) / 1e6;
    }
  }
  return null;
}

test('可变帧率多段粗剪后切点与声画仍对齐原时间轴', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-vfr-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';
  const cfr = join(dir, 'sync-cfr.mp4');
  const source = join(dir, 'sync-vfr.mp4');
  const output = join(dir, 'sync-cut.mp4');
  await run(ffmpeg, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=8',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=44100:duration=8',
    '-vf', "drawbox=c=white:t=fill:enable='lt(mod(t\\,1)\\,0.12)'",
    '-af', "volume=enable='gte(mod(t\\,1)\\,0.12)':volume=0",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '44100', cfr,
  ]);
  await run(ffmpeg, [
    '-v', 'error', '-i', cfr,
    '-vf', "select='eq(n\\,0)+gte(t-prev_selected_t\\,if(lt(t\\,1)\\,0.033\\,0.40))'",
    '-fps_mode', 'vfr', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'copy',
    '-video_track_timescale', '1000', source,
  ]);
  const original = await probe(source);
  const frames = await probeFrameTimes(source, original.video_index);
  const gaps = frames.slice(1).map((pts, i) => pts - frames[i]);
  assert(Math.max(...gaps) >= 300_000, `expected long VFR holds, got ${Math.max(...gaps)}`);
  const kept = [
    { start_us: 1_200_000, end_us: 2_800_000, output_start_us: 0 },
    { start_us: 3_200_000, end_us: 4_800_000, output_start_us: 1_600_000 },
    { start_us: 5_200_000, end_us: 8_000_000, output_start_us: 3_200_000 },
  ];
  validateVideoFrames(kept, frames, original.video_duration_us ?? original.duration_us);
  await exportVideo(source, { kept, output_duration_us: 6_000_000 }, output, original);
  const { format, streams } = JSON.parse(await run(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', output,
  ]));
  const video = streams.find(stream => stream.codec_type === 'video');
  const audio = streams.find(stream => stream.codec_type === 'audio');
  assert.equal(Number(video.start_time), 0);
  assert.equal(Number(audio.start_time), 0);
  assert(Math.abs(Number(format.duration) - 6) <= 0.042, JSON.stringify({ format, video, audio }));
  assert(Math.abs(Number(video.duration) - Number(audio.duration)) <= 0.042, JSON.stringify({ video, audio }));
  const sourceFlashes = await flashTimes(source);
  const outputFlashes = await flashTimes(output);
  const outputBeeps = await beepTimes(output, 44100);
  const sourceBeeps = await beepTimes(source, 44100);
  assert(sourceFlashes.length >= 2 && sourceBeeps.length >= 4, JSON.stringify({ sourceFlashes, sourceBeeps }));
  const offsets = [];
  for (const sourceFlash of sourceFlashes) {
    const expected = mapKeptTime(kept, Math.round(sourceFlash * 1e6));
    if (expected == null) continue;
    const flash = nearestTime(outputFlashes, expected);
    const beep = nearestTime(outputBeeps, expected);
    const flashErr = Math.round((flash - expected) * 1000);
    const av = Math.round((beep - flash) * 1000);
    offsets.push({ sourceFlash, expected, flash, beep, flashErr, av });
    assert(Math.abs(flashErr) <= 40, JSON.stringify(offsets));
    assert(Math.abs(av) <= 40, JSON.stringify(offsets));
  }
  assert(offsets.length >= 1, JSON.stringify({ sourceFlashes, kept }));
  const firstPts = (await run(ffprobe, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', output,
  ])).trim().split('\n')[0].split(',')[0];
  assert.equal(Number(firstPts), 0);
  t.diagnostic(`VFR 多段成片同步点 ${JSON.stringify(offsets)}，容器 ${format.duration}s`);
});

test('可变帧率且帧间隔不均匀时，剪切导出仍与计划对齐', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-vfr-timing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const file = join(dir, 'uneven.mp4');
  const output = join(dir, 'edited.mp4');
  // Keep a dense but uneven cadence: drop every third frame rather than leaving a 1s hole.
  await run(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=6',
    '-vf', "select='not(eq(mod(n\\,3)\\,2))',setpts=PTS-STARTPTS", '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
  ]);
  const original = await probe(file);
  assert(original.fps > 0 && original.fps <= 60, JSON.stringify(original));
  const frames = await probeFrameTimes(file, original.video_index);
  assert(frames.length > 40, `expected many remaining frames, got ${frames.length}`);
  const gaps = frames.slice(1).map((t, i) => t - frames[i]);
  assert(gaps.some(g => g > 50_000), 'expected at least one larger-than-40ms frame gap');
  const kept = [{ start_us: 1_000_000, end_us: 5_000_000, output_start_us: 0 }];
  validateVideoFrames(kept, frames, original.video_duration_us ?? original.duration_us);
  await exportVideo(file, { kept, output_duration_us: 4_000_000 }, output, original);
  const edited = await probe(output);
  assert(Math.abs(edited.duration_us - 4_000_000) < 42_000, JSON.stringify(edited));
  t.diagnostic(`不均匀 VFR 源帧 ${frames.length}，成片 ${edited.duration_us / 1e6}s`);
});

test('探测拒绝的 WebM 可在本机转成编辑器能打开的 MP4', { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'transcript-cut-convert-'));
  const service = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const exit = once(service, 'exit');
  t.after(async () => {
    service.kill();
    await exit;
    await rm(dir, { recursive: true, force: true });
  });
  const [startup] = await Promise.race([
    once(service.stdout, 'data'),
    exit.then(([code]) => { throw new Error(`服务器启动失败 ${code}`); }),
  ]);
  const base = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
  const webm = join(dir, 'reject.webm');
  await run(ffmpeg, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:v', 'libvpx', '-c:a', 'libvorbis', webm,
  ]);
  await assert.rejects(() => probe(webm), { message: /H\.264/ });
  const convertedDirect = join(dir, 'direct.mp4');
  await convertToEditorMp4(webm, convertedDirect);
  const direct = await probe(convertedDirect);
  assert.equal(direct.duration_us > 1_500_000 && direct.duration_us < 2_500_000, true, JSON.stringify(direct));
  const rejected = await fetch(base + '/api/assets', { method: 'POST', body: await readFile(webm) });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /H\.264/);
  const started = await fetch(base + '/api/convert', { method: 'POST', body: await readFile(webm) });
  const jobStart = await started.json();
  assert.equal(started.status, 202, JSON.stringify(jobStart));
  let job;
  for (let attempts = 0; attempts < 200; attempts++) {
    job = await (await fetch(`${base}/api/jobs/${jobStart.id}`)).json();
    if (job.state !== 'running') break;
    assert.match(job.stage, /^(convert|open)$/);
    await delay(150);
  }
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.equal(job.result.converted, true);
  const media = await fetch(base + job.result.media_url);
  assert.equal(media.status, 200);
  const imported = join(dir, 'opened.mp4');
  await writeFile(imported, Buffer.from(await media.arrayBuffer()));
  const metadata = await probe(imported);
  assert.equal(metadata.duration_us, job.result.duration_us);
  t.diagnostic(`WebM 已转成 ${metadata.duration_us / 1e6}s 的 H.264/AAC MP4`);
});
