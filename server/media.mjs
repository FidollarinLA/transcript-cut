import { spawn } from 'node:child_process';
import { copyFile, link, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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

export function validateOutput(plan, metadata) {
  if (!plan.kept.length) throw new Error('成片没有保留片段');
  if (plan.kept.length > 100) throw new Error('当前版本最多导出 100 个保留片段');
  const frameUs = Math.floor(second / metadata.fps);
  if (plan.kept.some(s => s.end_us - s.start_us < frameUs)) {
    throw new Error('有保留片段短于平均一帧，请调整切点后导出');
  }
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
  for (const [index, segment] of segments.entries()) {
    const covered = frameTimes.some((pts, frame) => {
      const displayEnd = frame + 1 < frameTimes.length ? frameTimes[frame + 1] : videoEndUs;
      return pts < segment.end_us && displayEnd > segment.start_us;
    });
    if (!covered) {
      throw new Error(`第 ${index + 1} 个保留片段没有视频帧，请扩大区间或调整切点`);
    }
  }
}

function segmentLeadPts(frameTimes, start_us, end_us) {
  let lead = null;
  for (const pts of frameTimes) {
    if (pts <= start_us) lead = pts;
    else {
      if (lead === null && pts < end_us) return pts;
      break;
    }
  }
  return lead;
}

export function isVariableFrameRate(frameTimes) {
  if (frameTimes.length < 3) return false;
  const gaps = [];
  for (let i = 1; i < frameTimes.length; i++) gaps.push(frameTimes[i] - frameTimes[i - 1]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  // A constant-rate file can jitter by about a millisecond after timestamp rounding.
  // A hold, a dropped frame, or a phone recording moves at least one gap farther than that.
  return gaps.some(gap => Math.abs(gap - median) > 2_000);
}

export async function exportVideo(file, plan, target, metadata, options = {}) {
  const frameTimes = await probeFrameTimes(file, metadata.video_index, options);
  const variable = isVariableFrameRate(frameTimes);
  const filters = [
    videoFilter(plan.kept, metadata.video_index, plan.output_duration_us, frameTimes, variable),
    ...audioFilters(plan.kept, metadata.audio_index, plan.output_duration_us),
  ];
  // Re-encode without -noautorotate so FFmpeg bakes display-matrix rotation into pixels
  // and drops the leftover matrix. Adding a second transpose would rotate twice.
  // Constant-rate sources keep their own frame spacing. Only a variable-rate source
  // is written at 60 fps, which is what fills a hold that ends inside a kept interval.
  const rate = variable
    ? ['-fps_mode', 'cfr']
    : ['-enc_time_base:v', '1:1000000', '-fps_mode', 'vfr'];
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-n', '-i', file,
    '-filter_complex', filters.join(';'),
    '-map', '[outv]', '-map', '[outa]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'rotate=0',
    ...rate, '-movflags', '+faststart', target,
  ], { timeout: 45 * 60_000, signal: options.signal });
}

function lastMappedPts(segments, frameTimes) {
  const segment = segments.at(-1);
  let last = segmentLeadPts(frameTimes, segment.start_us, segment.end_us);
  for (const pts of frameTimes) {
    if (pts >= segment.start_us && pts < segment.end_us) last = pts;
  }
  if (last == null) return 0;
  if (last < segment.start_us) return segment.output_start_us;
  return last - segment.start_us + segment.output_start_us;
}

function videoFilter(segments, index, duration, frameTimes, variable) {
  const escape = expression => expression.replaceAll(',', '\\,');
  // Keep the frame that is still on screen at the in-point. VFR holds make that
  // frame's PTS earlier than the cut; dropping it would snap later frames forward.
  const keep = segments.map(segment => {
    const lead = segmentLeadPts(frameTimes, segment.start_us, segment.end_us) ?? segment.start_us;
    return `gte(pts,${Math.max(0, lead - 1)})*lt(pts,${segment.end_us})`;
  }).join('+');
  const shifted = s => `if(lt(PTS,${s.start_us}),${s.output_start_us},PTS-(${s.start_us}-${s.output_start_us}))`;
  let mapped = shifted(segments.at(-1));
  for (let i = segments.length - 2; i >= 0; i--) {
    const segment = segments[i];
    mapped = `if(lt(PTS,${segment.end_us}),${shifted(segment)},${mapped})`;
  }
  const length = (duration / second).toFixed(6);
  // Do not rebase with STARTPTS: that shift is the in-point gap on VFR and desyncs audio.
  if (!variable) {
    // Hold the last source frame if the video track is shorter than the plan (audio-longer inputs).
    // tpad must run before the plan setpts: after setpts, stop=-1 hangs on FFmpeg 7.
    return `[0:${index}]settb=AVTB,select=${escape(keep)},tpad=stop_mode=clone:stop=-1,setpts=${escape(mapped)},trim=duration=${length}[outv]`;
  }
  // fps fills a VFR hold: the on-screen frame lasts until the next timestamp, and a kept
  // interval that ends inside that hold must keep the picture for the whole interval.
  // Pad only the missing tail, including a video track shorter than the plan.
  const missing = Math.max(0, duration - lastMappedPts(segments, frameTimes));
  const tail = missing > 0 ? `,tpad=stop_mode=clone:stop_duration=${(missing / second).toFixed(6)}` : '';
  return `[0:${index}]settb=AVTB,select=${escape(keep)},setpts=${escape(mapped)},fps=60${tail},trim=duration=${length}[outv]`;
}

function audioFilters(segments, index, duration) {
  const seconds = us => (us / second).toFixed(6);
  const length = seconds(duration);
  const finish = `apad=whole_dur=${length},atrim=duration=${length}[outa]`;
  const count = segments.length;
  const filters = [];
  if (count > 1) {
    const branches = segments.map((_, i) => `[a${i}]`).join('');
    filters.push(`[0:${index}]asplit=${count}${branches}`);
  }
  for (const [i, segment] of segments.entries()) {
    const trim = `start=${seconds(segment.start_us)}:end=${seconds(segment.end_us)}`;
    const input = count > 1 ? `[a${i}]` : `[0:${index}]`;
    const output = count > 1 ? `[ca${i}]` : `,${finish}`;
    filters.push(`${input}atrim=${trim},asetpts=PTS-STARTPTS${output}`);
  }
  if (count > 1) {
    const clips = segments.map((_, i) => `[ca${i}]`).join('');
    filters.push(`${clips}concat=n=${count}:v=0:a=1,${finish}`);
  }
  return filters;
}
