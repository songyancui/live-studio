import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const root = fileURLToPath(new URL('../', import.meta.url));
const bundled = join(root, '.local', 'bin', 'ffmpeg');
export const ffmpegPath = process.env.FFMPEG_PATH || (existsSync(bundled) ? bundled : 'ffmpeg');
// FFREPORT 会将包括推流 URL 在内的完整命令写入磁盘。
export const ffmpegEnv = { ...process.env };
delete ffmpegEnv.FFREPORT;
export const profiles = {
  '360p':  { width: 640,  height: 360,  fps: 25, bitrateKbps: 800 },
  '720p':  { width: 1280, height: 720,  fps: 25, bitrateKbps: 2500 },
  '1080p': { width: 1920, height: 1080, fps: 30, bitrateKbps: 4500 },
};

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function validateFileName(name) {
  if (typeof name !== 'string' || !/^[^./\\\p{C}][^/\\\p{C}]*\.(mp4|m4v|mov|mkv|webm|flv|ts)$/iu.test(name)
      || Buffer.byteLength(name) > 200) {
    throw new ApiError(400, '请使用媒体目录内的 MP4、MOV、MKV、WebM、FLV 或 TS 文件');
  }
  return name;
}

export function validateTarget(value) {
  if (value == null) return null;
  if (typeof value === 'string' && value.length <= 4096 && /^rtmps?:\/\/[^/]+\/.+/i.test(value)
      && !/[\s\\#\p{C}]/u.test(value) && URL.canParse(value)) {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password && url.port !== '0' && url.pathname.length > 1) return value;
  }
  throw new ApiError(400, '请填写包含推流路径的完整 RTMP 或 RTMPS 地址');
}

export function normalize(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, '请求格式错误');
  const { name, source, profile = '720p', orientation = 'portrait', destination } = input;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /\p{Cc}/u.test(name))
    throw new ApiError(400, '任务名称须为 1 至 60 个字符');
  if (typeof profile !== 'string' || !Object.hasOwn(profiles, profile) || !['landscape','portrait'].includes(orientation))
    throw new ApiError(400, '不支持的画质或画面方向');
  let selected;
  switch (source?.type) {
    case 'test':
      selected = { type: 'test' };
      break;
    case 'file':
      if (source.loop !== undefined && typeof source.loop !== 'boolean') throw new ApiError(400, '循环开关必须是布尔值');
      selected = { type: 'file', file: validateFileName(source.file), loop: source.loop ?? true };
      break;
    case 'udp':
      if (!Number.isInteger(source.port) || source.port < 1024 || source.port > 65535)
        throw new ApiError(400, '本机 UDP 端口须在 1024 至 65535 之间');
      selected = { type: 'udp', port: source.port };
      break;
    default:
      throw new ApiError(400, '请选择测试源、视频文件或本机 UDP 输入');
  }
  const output = { ...profiles[profile] };
  if (orientation === 'portrait') [output.width, output.height] = [output.height, output.width];
  return { name: name.trim(), source: selected, profile, orientation, output, destination: validateTarget(destination) };
}
