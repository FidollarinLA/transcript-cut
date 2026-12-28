import { spawn } from 'node:child_process';
import { copyFile, link, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { dispatch } from '../_build/js/release/build/core/core.js';
import { plainMediaError } from '../web/media-error.js';

const ffmpeg = process.env.FFMPEG_BIN ? resolve(process.env.FFMPEG_BIN) : 'ffmpeg';
const ffprobe = process.env.FFPROBE_BIN ? resolve(process.env.FFPROBE_BIN) : 'ffprobe';
const model = process.env.WHISPER_MODEL && resolve(process.env.WHISPER_MODEL);
export const hasModel = Boolean(model);
const second = 1_000_000;

function cancelledError() {
  const error = new Error('已取消导出。当前剪辑没有改动。');
  error.code = 'CANCELLED';
  return error;
}

export function run(program, args, { cwd, timeout = 120_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledError());
      return;
    }
    const child = spawn(program, args, {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2500); });
    child.once('error', error => {
      finish(reject, error.code === 'ENOENT'
        ? new Error('找不到本机的 FFmpeg 或 ffprobe。请先安装后再试。')
        : new Error(plainMediaError(error.message)));
    });
    child.once('close', code => {
      if (timedOut) finish(reject, new Error('媒体处理超时。请换一段较短的视频，或稍后重试。'));
      else if (signal?.aborted) finish(reject, cancelledError());
      else if (code === 0) finish(resolve, stdout);
      else finish(reject, new Error(plainMediaError(stderr.trim() || `媒体进程退出，代码 ${code}`)));
    });
  });
}

function parseRotation(stream) {
  const side = stream.side_data_list?.find(s => s.rotation !== undefined || s.side_data_type === 'Display Matrix');
  const raw = side?.rotation ?? stream.tags?.rotate ?? stream.tags?.ROTATION ?? 0;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return ((Math.round(num) % 360) + 360) % 360;
}

function parseRate(str) {
  if (!str || typeof str !== 'string') return null;
  const [n, d] = str.split('/').map(Number);
  const rate = n / d;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

export async function inspectMedia(file) {
  return JSON.parse(await run(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', file,
  ]));
}

export async function convertToEditorMp4(input, output) {
  const { format, streams } = await inspectMedia(input);
  const video = streams.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.filter(s => s.codec_type === 'audio');
  if (!video.length) throw new Error('转换需要一条视频轨');
  if (!audio.length) throw new Error('转换需要一条音轨');
  const duration = Number(format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取视频时长');
  if (duration > 3600) throw new Error('支持范围为一小时以内的视频');
  const fps = parseRate(video[0].avg_frame_rate) ?? parseRate(video[0].r_frame_rate);
  const filters = ['scale=trunc(iw*sar/2)*2:trunc(ih/2)*2', 'setsar=1'];
  if (fps && fps > 60) filters.push('fps=30');
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-n',
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0',
    '-vf', filters.join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-ar', '48000',
    '-movflags', '+faststart',
    output,
  ], { timeout: 45 * 60_000 });
}

export async function probe(file) {
  const { format, streams } = JSON.parse(await run(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', file,
  ]));
  const video = streams.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.filter(s => s.codec_type === 'audio');
  if (!format.format_name.split(',').includes('mp4') || video.length !== 1 || audio.length !== 1
    || video[0].codec_name !== 'h264' || audio[0].codec_name !== 'aac') {
    throw new Error('请选择一条 H.264 视频轨和一条 AAC 音频轨的 MP4');
  }
  const coded_width = video[0].width;
  const coded_height = video[0].height;
  const rotation = parseRotation(video[0]);
  const isQuarterTurn = rotation === 90 || rotation === 270;
  const width = isQuarterTurn ? coded_height : coded_width;
  const height = isQuarterTurn ? coded_width : coded_height;
  const fps = parseRate(video[0].avg_frame_rate) ?? parseRate(video[0].r_frame_rate) ?? 0;
  const duration_us = Math.round(Number(format.duration) * second);
  if (!Number.isSafeInteger(duration_us) || duration_us <= 0 || duration_us > 3_600 * second
    || !Number.isFinite(fps) || fps <= 0 || fps > 60 || width % 2 || height % 2) {
    throw new Error('支持范围为一小时以内、最高 60 fps 且宽高为偶数的 MP4');
  }
  if ([format, video[0], audio[0]].some(s =>
    !Number.isFinite(Number(s.start_time)) || Math.abs(Number(s.start_time)) > 0.001)) {
    throw new Error('该视频的轨道起点不是 0 秒，请先转码后导入');
  }
  const trackDuration = stream => {
    const value = Math.round(Number(stream.duration) * second);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  };
  return {
    width, height,
    displayed_width: width,
    displayed_height: height,
    coded_width,
    coded_height,
    rotation,
    fps, duration_us,
    video_index: video[0].index, audio_index: audio[0].index,
    video_duration_us: trackDuration(video[0]),
    audio_duration_us: trackDuration(audio[0]),
  };
}

function timestamp(hours, minutes, seconds, millis) {
  return (((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(millis)) * 1000;
}

export function parseSrt(input, duration) {
  const spans = [];
  // 条目之间多出来的空行只当分隔，不当成空白字幕。
  const blocks = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
    .split(/\n[ \t]*\n/)
    .map(block => block.trim())
    .filter(Boolean);
  if (!blocks.length) throw new Error('这份字幕是空的。请换一份带时间的 SRT。');
  if (blocks.length > 5000) throw new Error('字幕片段超过 5000 条');
  for (const block of blocks) {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const times = lines.shift()?.trim().match(/^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{1,3})\s+-->\s+(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{1,3})(?:\s+.*)?$/);
    const text = lines.join(' ').trim();
    if (!times || !text) throw new Error('SRT 包含无效时间码或空白字幕');
    const start_us = timestamp(...times.slice(1, 5));
    const end_us = timestamp(...times.slice(5, 9));
    if (!Number.isSafeInteger(end_us) || start_us >= duration || end_us <= start_us || end_us > duration + 100_000) {
      throw new Error('字幕时间超出视频范围，请检查字幕和视频是否匹配');
    }
    spans.push({ id: `span-${spans.length + 1}`, start_us, end_us: Math.min(end_us, duration), text });
  }
  return spans.sort((a, b) => a.start_us - b.start_us);
}

export async function makeDemo(file) {
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-n',
    '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=25:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file,
  ]);
}

export async function transcribe(file, taskDir, duration, language) {
  if (!model) throw new Error('请设置 WHISPER_MODEL 后重启，或直接导入 SRT');
  if (!['zh', 'en', 'auto'].includes(language)) throw new Error('转写语言无效');
  const localModel = resolve(taskDir, 'model.bin');
  try {
    await link(model, localModel);
  } catch (error) {
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EACCES'].includes(error.code)) throw error;
    await copyFile(model, localModel);
  }
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000',
    '-af', `whisper=model=model.bin:destination=transcript.srt:language=${language}:queue=25:use_gpu=0:format=srt`,
    '-f', 'null', '-',
  ], { cwd: taskDir, timeout: 45 * 60_000 });
  const spans = parseSrt(await readFile(resolve(taskDir, 'transcript.srt'), 'utf8'), duration);
  return spans;
}

function keptForCore(segments) {
  return segments.map(segment => ({
    start_us: segment.start_us,
    end_us: segment.end_us,
    output_start_us: segment.output_start_us ?? 0,
  }));
}

function coreJson(payload) {
  const input = JSON.stringify(payload, (key, value) => {
    if (key === 'frame_times' && Array.isArray(value)) return value.map(String);
    if (!key.endsWith('_us')) return value;
    if (!Number.isSafeInteger(value)) throw new Error('无法解析编辑请求：时标必须是整数微秒');
    return String(value);
  });
  const result = JSON.parse(dispatch(input));
  if (result.error) throw new Error(result.error);
  return result;
}

export function validateOutput(plan, metadata) {
  coreJson({ action: 'validate_output', kept: keptForCore(plan.kept), fps: metadata.fps });
}

export async function probeFrameTimes(file, videoIndex, options = {}) {
  const packets = await run(ffprobe, [
    '-v', 'error', '-select_streams', String(videoIndex),
    '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file,
  ], options);
  const times = [];
  for (const line of packets.split('\n')) {
    const pts = line.split(',', 1)[0].trim();
    const us = Math.round(Number(pts) * second);
    if (pts && Number.isSafeInteger(us)) times.push(us);
  }
  if (!times.length) throw new Error('视频轨没有可定位的帧');
  return times.sort((a, b) => a - b);
}

export function validateVideoFrames(segments, frameTimes, videoEndUs) {
  coreJson({
    action: 'validate_video_frames',
    kept: keptForCore(segments),
    frame_times: frameTimes,
    video_end_us: videoEndUs,
  });
}

export function isVariableFrameRate(frameTimes) {
  return coreJson({ action: 'is_variable_frame_rate', frame_times: frameTimes }).variable;
}

export async function exportVideo(file, plan, target, metadata, options = {}) {
  const frameTimes = await probeFrameTimes(file, metadata.video_index, options);
  const { filter_complex, ffmpeg_args } = coreJson({
    action: 'export_plan',
    kept: keptForCore(plan.kept),
    video_index: metadata.video_index,
    audio_index: metadata.audio_index,
    output_duration_us: plan.output_duration_us,
    frame_times: frameTimes,
  });
  // Re-encode without -noautorotate so FFmpeg bakes display-matrix rotation into pixels
  // and drops the leftover matrix. Adding a second transpose would rotate twice.
  // Constant-rate sources keep their own frame spacing. Only a variable-rate source
  // is written at 60 fps, which is what fills a hold that ends inside a kept interval.
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-n', '-i', file,
    '-filter_complex', filter_complex,
    '-map', '[outv]', '-map', '[outa]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'rotate=0',
    ...ffmpeg_args, '-movflags', '+faststart', target,
  ], { timeout: 45 * 60_000, signal: options.signal });
}
