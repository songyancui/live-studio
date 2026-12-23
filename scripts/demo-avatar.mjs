// 代替尚未接入的数字人渲染进程。单独运行，可独立停止，以便测试断流恢复。
import { spawn } from 'node:child_process';
import { ffmpegPath } from '../src/config.mjs';

const port = Number(process.argv[2] ?? 23000);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('UDP 端口须为 1024 至 65535 的整数');
}
const target = 'udp://127.0.0.1:' + port + '?pkt_size=1316';
const sender = spawn(ffmpegPath, [
  '-hide_banner', '-nostdin', '-loglevel', 'error',
  '-re', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=25',
  '-re', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000,volume=0.12',
  '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
  '-g', '25', '-sc_threshold', '0', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
  '-muxdelay', '0', '-f', 'mpegts', target,
], { stdio: ['ignore', 'ignore', 'inherit'] });
sender.on('spawn', () => console.log('模拟数字人发送竖屏测试图和提示音到 ' + target + '，按 Ctrl+C 停止'));
sender.on('error', () => { console.error('无法启动 FFmpeg'); process.exitCode = 1; });
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  stopping = true;
  sender.kill('SIGTERM');
});
sender.on('close', code => { if (!stopping && code !== 0) process.exitCode = 1; });
