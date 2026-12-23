import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, lstat, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ApiError, ffmpegPath, ffmpegEnv, validateFileName } from './config.mjs';
import { probeArgs } from './ffmpeg.mjs';

const run = promisify(execFile);
const maxBytes = 1024 ** 3;

export async function version() {
  try {
    const { stdout } = await run(ffmpegPath, ['-version'], { timeout: 5000, env: ffmpegEnv });
    return stdout.match(/^ffmpeg version (\S+)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function probe(path) {
  try {
    const { stderr } = await run(ffmpegPath, probeArgs(path), {
      timeout: 10000, maxBuffer: 512 * 1024, killSignal: 'SIGKILL', env: ffmpegEnv,
    });
    return /Stream #0:\d+[^\n]*: Audio:/.test(stderr.split('Output #0, null,').at(-1));
  } catch {
    throw new ApiError(422, 'FFmpeg 无法读取素材，请检查文件是否包含有效视频');
  }
}

export async function prepareSource(dir, source) {
  if (source.type !== 'file') return source;
  const path = join(dir, validateFileName(source.file));
  const stat = await lstat(path).catch(() => null);
  if (!stat?.isFile()) throw new ApiError(404, '找不到该视频文件');
  return { ...source, path, hasAudio: await probe(path) };
}

export async function listMedia(dir) {
  return (await readdir(dir, { withFileTypes: true }))
    .filter(entry => {
      if (!entry.isFile()) return false;
      try { validateFileName(entry.name); return true; } catch { return false; }
    })
    .map(({ name }) => ({ name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

// 先写入随机临时文件并探测，成功后用硬链接原子发布，同名素材不会被覆盖。
export async function upload(dir, name, request) {
  validateFileName(name);
  const size = Number(request.headers['content-length']);
  if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes) throw new ApiError(413, '请选择不超过 1 GiB 的视频文件');
  const temp = join(dir, '.' + randomUUID());
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(request);
    await handle.close();
    await probe(temp);
    await link(temp, join(dir, name));
    return { name };
  } catch (err) {
    if (err.code === 'EEXIST') throw new ApiError(409, '同名素材已存在，请修改文件名或直接选择已有素材');
    throw err;
  } finally {
    await handle.close();
    await unlink(temp).catch(() => {});
  }
}
