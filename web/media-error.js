export function plainMediaError(message) {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '媒体处理未能完成。请换一份文件再试。';
  const leaked = /\/tmp\/|\/var\/|\\Users\\|moov atom|Invalid data found/i.test(text);
  if (/[\u4e00-\u9fff]/.test(text) && !leaked) return text;
  if (/超时|timeout/i.test(text)) return '媒体处理超时。请换一段较短的视频，或稍后重试。';
  if (/moov atom|invalid data|invalid argument|no such file|error opening input|unknown format|invalid nal/i.test(text)) {
    return '无法读取这个视频。请确认文件完整，或改用「转换并导入」。';
  }
  return '媒体处理未能完成。请确认文件能播放，或改用「转换并导入」后再试。';
}
