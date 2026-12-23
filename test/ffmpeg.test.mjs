import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { ffmpegEnv, ffmpegPath } from '../src/config.mjs';
import { buildArgs, probeArgs } from '../src/ffmpeg.mjs';

const profile = { width: 720, height: 1280, fps: 30, bitrateKbps: 2500 };
const hlsDir = '/tmp/预览 1';
const file = { type: 'file', path: '/media/演示 & 样片.mp4', hasAudio: true, loop: false };
const argsFor = (source, destination = null) => buildArgs({ source, profile, destination, hlsDir });
const values = (args, flag) => args.flatMap((item, i) => item === flag ? [args[i + 1]] : []);

test('测试图输出带有独立的 JPEG 预览和进度通道，HLS 使用滚动窗口', () => {
  const args = argsFor({ type: 'test' });
  const [video, audio] = values(args, '-i');
  assert.match(video, /testsrc2.*720x1280.*30/);
  assert.match(audio, /sine=.*volume=/);
  assert.deepEqual(values(args, '-map'), ['[main]', '1:a:0', '[preview]']);
  assert.deepEqual(values(args, '-c:v'), ['libx264', 'mjpeg']);
  assert.deepEqual(values(args, '-c:a'), ['aac']);
  assert.deepEqual(values(args, '-g'), ['60']);
  assert.deepEqual(values(args, '-b:v'), ['2500k']);
  assert.deepEqual(values(args, '-progress'), ['pipe:3']);
  assert.match(values(args, '-filter_complex')[0], /fps=1,scale=480:-2/);
  assert.equal(args.at(-1), 'pipe:1');
  assert.ok(args.includes(hlsDir + '/index.m3u8'));
  assert.deepEqual(values(args, '-hls_time'), ['2']);
  assert.deepEqual(values(args, '-hls_list_size'), ['4']);
  assert.match(values(args, '-hls_flags')[0], /delete_segments/);
});

test('RTMPS 推流地址以单个参数传递，保留查询串，跳过本地 HLS', () => {
  const url = 'rtmps://example.test/live/id?a=1&b=2';
  const args = argsFor({ type: 'test' }, url);
  assert.equal(args.filter(item => item === url).length, 1);
  assert.deepEqual(values(args, '-f'), ['lavfi', 'lavfi', 'flv', 'image2pipe']);
  assert.ok(!args.some(item => item.includes(hlsDir)));
});

test('探测与推流只接受单个本地文件和许可的容器格式', () => {
  const probe = probeArgs(file.path);
  assert.deepEqual(values(probe, '-map'), ['0:V:0', '0:a:0?']);
  for (const args of [probe, argsFor(file)]) {
    assert.deepEqual(values(args, '-i'), [file.path]);
    assert.deepEqual(values(args, '-protocol_whitelist'), ['file']);
    const formats = values(args, '-format_whitelist')[0].split(',');
    assert.ok(formats.includes('mov') && formats.includes('matroska'));
    assert.ok(!formats.includes('concat') && !formats.includes('hls'));
    assert.ok(args.indexOf('-format_whitelist') < args.indexOf('-i'));
  }
});

test('音轨不足时补齐，单次播放随视频结束，循环素材持续推流', () => {
  const once = argsFor(file);
  assert.ok(once.includes('-re') && !once.includes('-stream_loop'));
  assert.ok(once.includes('-shortest'));
  assert.match(values(once, '-af')[0], /apad/);
  assert.equal(values(once, '-map')[1], '0:a:0');
  const silent = argsFor({ ...file, hasAudio: false });
  assert.match(values(silent, '-i')[1], /anullsrc/);
  assert.equal(values(silent, '-map')[1], '1:a:0');
  assert.ok(silent.includes('-shortest'));
  const loop = argsFor({ ...file, loop: true });
  assert.deepEqual(values(loop, '-stream_loop'), ['-1']);
  assert.ok(loop.indexOf('-stream_loop') < loop.indexOf('-i'));
  assert.ok(!loop.includes('-shortest'));
});

test('数字人流限定本机 UDP 和 MPEG-TS，按到包节奏接收双轨', () => {
  const args = argsFor({ type: 'udp', port: 22345 });
  assert.equal(values(args, '-f')[0], 'mpegts');
  assert.deepEqual(values(args, '-protocol_whitelist'), ['udp']);
  const url = new URL(values(args, '-i')[0]);
  assert.equal(url.host, '127.0.0.1:22345');
  assert.equal(url.searchParams.get('localaddr'), '127.0.0.1');
  assert.equal(values(args, '-map')[1], '0:a:0');
  assert.ok(!args.includes('-re'));
});

test('文件与 UDP 共用竖屏背景滤镜，测试图和横屏输出保持原路径', () => {
  const filter = args => values(args, '-filter_complex')[0];
  const portrait = filter(argsFor(file));
  assert.equal(filter(argsFor({ type: 'udp', port: 22345 })), portrait);
  assert.match(portrait, /gblur=.*enable='lt\(h,1280\)'/);
  assert.doesNotMatch(filter(argsFor({ type: 'test' })), /gblur|overlay/);
  const landscape = { ...profile, width: 1280, height: 720 };
  assert.doesNotMatch(filter(buildArgs({ source: file, profile: landscape, hlsDir })), /gblur|overlay/);
});

test('实际合成保留横屏画面的左右边缘，模糊背景铺满，原生竖屏无变暗', t => {
  const filter = values(argsFor(file), '-filter_complex')[0];
  const { width, height } = profile;
  for (const size of ['640x360', '720x1280']) {
    const pattern = `color=white:s=${size}:r=30:d=0.2,` +
      'drawbox=x=0:w=40:h=ih:color=black:t=fill,drawbox=x=iw-40:w=40:h=ih:color=black:t=fill';
    const result = spawnSync(ffmpegPath, [
      '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', pattern,
      '-filter_complex', filter + ';[preview]nullsink', '-map', '[main]',
      '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1',
    ], { env: ffmpegEnv, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 2 ** 21 });
    if (result.error?.code === 'ENOENT') return t.skip('没有可用的 FFmpeg');
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.length, width * height * 1.5);
    const y = (x, row) => result.stdout[row * width + x];
    assert.ok(y(10, 640) < 30 && y(710, 640) < 30 && y(360, 640) > 230);
    for (const row of [10, 1270]) {
      const center = y(360, row);
      if (size === '640x360') assert.ok(center > 160 && center < 225);
      else assert.equal(center, y(360, 640));
    }
  }
});
