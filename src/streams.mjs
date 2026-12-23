import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ApiError, ffmpegPath, ffmpegEnv, normalize } from './config.mjs';
import { buildArgs } from './ffmpeg.mjs';
import { prepareSource } from './media.mjs';

const active = new Set(['starting', 'running', 'retrying', 'stopping']);
const retryDelays = [1000, 2000, 4000];

// FFmpeg 的原始错误经常带有完整签名地址。只向客户端发送可操作的分类。
function failure(stderr) {
  if (/address already in use/i.test(stderr)) return 'UDP 端口已被占用';
  if (/connection refused/i.test(stderr)) return '目标拒绝连接，请检查推流地址和端口';
  if (/failed to resolve|name or service not known/i.test(stderr)) return '推流域名解析失败';
  if (/denied|unauthorized|forbidden|authentication|badname/i.test(stderr)) return '推流被拒绝，请检查推流码和有效期';
  if (/unknown encoder|encoder .*not found/i.test(stderr)) return '缺少编码器，请检查 FFmpeg 环境';
  if (/no space left/i.test(stderr)) return '本地磁盘空间不足';
  if (/matches no streams|invalid data|decoding/i.test(stderr)) return '输入音视频不完整或无法解码';
  if (/connection|broken pipe|i\/o error/i.test(stderr)) return '推流连接中断，请检查网络和目标服务';
  return 'FFmpeg 异常退出，请检查输入源、推流目标与编码环境';
}

class Stream {
  constructor(config, runDir) {
    this.id = randomUUID();
    this.config = config;
    this.hlsDir = join(runDir, this.id);
    this.events = [];
    this.status = 'stopped';
    this.createdAt = Date.now();
  }

  get active() { return active.has(this.status); }

  event(message, level = 'info') {
    this.events.unshift({ time: Date.now(), level, message });
    this.events.length = Math.min(50, this.events.length);
  }

  snapshot() {
    const { name, source, profile, orientation, output, destination } = this.config;
    return {
      id: this.id, name, source, profile, orientation, output,
      target: destination ? new URL(destination).protocol.slice(0, -1).toUpperCase() : 'HLS',
      status: this.status, active: this.active, createdAt: this.createdAt,
      startedAt: this.startedAt, endedAt: this.endedAt, retries: this.retries,
      metrics: this.metrics, previewAt: this.previewAt, events: this.events,
    };
  }

  start(input) {
    if (this.status === 'completed') this.clearHls();
    this.input = input;
    this.retries = 0;
    this.startedAt = Date.now();
    this.endedAt = null;
    this.event('正在启动 FFmpeg 编码进程');
    this.launch();
  }

  launch() {
    this.status = 'starting';
    this.preview = this.previewAt = null;
    this.metrics = { fps: null, speed: null, frame: 0, dropped: 0, elapsed: 0 };
    const { output, destination } = this.config;
    const { input, hlsDir } = this;
    if (input.type === 'udp') this.event('等待本机 UDP 端口 ' + input.port + ' 的 MPEG-TS 音视频');
    let child;
    try {
      if (!destination) mkdirSync(hlsDir, { recursive: true });
      const args = buildArgs({ source: input, profile: output, destination, hlsDir });
      child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe'], env: ffmpegEnv });
    } catch {
      this.finish('failed', '无法启动 FFmpeg，请检查路径与目录权限');
      return;
    }
    this.child = child;
    this.closed = new Promise(resolve => child.once('close', resolve));
    let stderr = '', reason, lastFrameAt = Date.now(), runningAt;
    child.on('error', () => { reason = '无法运行 FFmpeg，请检查程序路径与执行权限'; });
    child.stderr.setEncoding('utf8').on('data', s => { stderr = (stderr + s).slice(-4096); });
    let pending = Buffer.alloc(0);
    child.stdout.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      let end;
      while ((end = pending.indexOf('\xff\xd9', 0, 'latin1')) !== -1) {
        this.preview = pending.subarray(0, end + 2);
        this.previewAt = Date.now();
        pending = pending.subarray(end + 2);
      }
      if (pending.length > 2 * 1024 * 1024) pending = Buffer.alloc(0);
    });
    const reader = createInterface({ input: child.stdio[3] });
    reader.on('line', line => {
      const [key, value] = line.split('=');
      const n = parseFloat(value);
      if (!Number.isFinite(n) || this.status === 'stopping') return;
      if (key === 'frame' && n > this.metrics.frame) {
        this.metrics.frame = n;
        lastFrameAt = Date.now();
        if (!runningAt) {
          runningAt = lastFrameAt;
          this.status = 'running';
          this.event(destination ? '已开始向推流目标发送音视频' : '本地预览已启动，正在生成 HLS 分片', 'success');
        }
        if (lastFrameAt - runningAt > 60000) this.retries = 0;
      }
      if (key === 'fps' && n > 0) this.metrics.fps = n;
      if (key === 'speed') this.metrics.speed = n;
      if (key === 'drop_frames') this.metrics.dropped = n;
      if (key === 'out_time_us') this.metrics.elapsed = Math.max(0, n / 1e6);
    });
    const watchdog = setInterval(() => {
      if (this.status === 'stopping') return;
      const waiting = !runningAt && input.type === 'udp';
      if (Date.now() - lastFrameAt > (waiting ? 45000 : 20000)) {
        reason = waiting ? '未收到数字人音视频，请检查发送端口' : '编码进度超时，未收到新画面';
        child.kill('SIGKILL');
      }
    }, 1000);
    child.once('close', code => {
      clearInterval(watchdog);
      this.child = null;
      if (this.status === 'stopping') return this.finish('stopped', '任务已停止');
      if (code === 0 && input.type === 'file' && !input.loop) return this.finish('completed', '视频播放完毕');
      const message = reason || failure(stderr);
      if (this.retries >= retryDelays.length) return this.finish('failed', message + '，已停止重试');
      this.status = 'retrying';
      const delay = retryDelays[this.retries++];
      this.event(message + '，' + delay / 1000 + ' 秒后重试（' + this.retries + '/3）', 'warning');
      this.retry = setTimeout(() => { this.clearHls(); this.launch(); }, delay);
    });
  }

  clearHls() {
    try { rmSync(this.hlsDir, { recursive: true, force: true }); }
    catch { this.event('未能清理本地预览分片', 'warning'); }
  }

  finish(status, message) {
    this.status = status;
    this.endedAt = Date.now();
    this.event(message, status === 'failed' ? 'error' : 'info');
    // 自然结束后保留滚动窗口和 ENDLIST，让播放器有时间读完最后几个分片。
    if (status !== 'completed') {
      this.preview = this.previewAt = null;
      this.clearHls();
    }
  }

  async stop() {
    if (!this.active) return;
    if (this.status === 'stopping') return this.closed;
    clearTimeout(this.retry);
    if (!this.child) return this.finish('stopped', '任务已停止');
    this.status = 'stopping';
    const child = this.child;
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 2500);
    await this.closed;
    clearTimeout(force);
  }
}

export class Streams {
  items = new Map();
  closing = false;
  probing = 0;

  constructor(mediaDir, runDir, limit) {
    this.mediaDir = mediaDir;
    this.runDir = runDir;
    this.limit = limit;
  }

  get(id) {
    const stream = this.items.get(id);
    if (!stream) throw new ApiError(404, '找不到任务');
    return stream;
  }

  list() {
    return Array.from(this.items.values(), s => s.snapshot()).reverse();
  }

  async start(body, id) {
    const job = id ? this.get(id) : new Stream(normalize(body), this.runDir);
    const { source, destination } = job.config;
    let input = source;
    if (source.type === 'file') {
      if (this.probing >= this.limit) throw new ApiError(429, '正在检查其他素材，请稍后重试');
      this.probing++;
      try { input = await prepareSource(this.mediaDir, source); }
      finally { this.probing--; }
    }
    // 异步文件检查结束后，在同一事件循环内检查限额和占用情况并预留任务。
    if (this.closing) throw new ApiError(503, '服务正在关闭');
    if (id) this.get(id);
    if (job.active) throw new ApiError(409, '任务尚未停止');
    if (!id && this.items.size >= 50) throw new ApiError(409, '任务数量达到上限，请删除历史任务');
    const busy = [...this.items.values()].filter(s => s.active);
    if (busy.length >= this.limit) throw new ApiError(409, '已达到同时运行的任务上限');
    if (source.type === 'udp' && busy.some(s => s.config.source.port === source.port))
      throw new ApiError(409, '该 UDP 输入端口正在使用');
    if (destination && busy.some(s => destination === s.config.destination))
      throw new ApiError(409, '该推流目标已有运行中的任务');
    this.items.set(job.id, job);
    job.start(input);
    return job;
  }

  delete(id) {
    const job = this.get(id);
    if (job.active) throw new ApiError(409, '请先停止任务');
    job.clearHls();
    this.items.delete(id);
  }

  async close() {
    this.closing = true;
    await Promise.all([...this.items.values()].map(job => job.stop()));
  }
}
