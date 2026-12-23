import { join } from 'node:path';

// 探测和正式推流使用同样的限制，避免将播放列表或 concat 脚本当作本地素材。
function localInput(path) {
  return [
    '-protocol_whitelist', 'file',
    '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,flv,mpegts',
    '-i', path,
  ];
}

export function probeArgs(path) {
  // 大写 V 排除封面图。只封装一小段到空设备，无需另装 ffprobe。
  return [
    '-nostdin', '-hide_banner', '-nostats', '-loglevel', 'info',
    ...localInput(path),
    '-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1',
    '-t', '0.1', '-c', 'copy', '-f', 'null', '-',
  ];
}

function inputs(source, { width, height, fps }) {
  switch (source.type) {
    case 'test':
      return [
        '-re', '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=${fps}`,
        '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000,volume=0.12',
      ];
    case 'file':
      return [
        '-re', ...(source.loop ? ['-stream_loop', '-1'] : []),
        ...localInput(source.path),
        ...(source.hasAudio ? [] : [
          '-re', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        ]),
      ];
    case 'udp':
      // UDP 输入已按实时时钟送入，再用 -re 会让接收缓冲区不断积压。
      return [
        '-protocol_whitelist', 'udp', '-f', 'mpegts',
        '-analyzeduration', '1000000', '-probesize', '1000000',
        '-i', `udp://127.0.0.1:${source.port}?localaddr=127.0.0.1&fifo_size=32768&overrun_nonfatal=1&timeout=60000000`,
      ];
    default:
      throw new TypeError('未知的音视频来源');
  }
}

function portraitCanvas(width, height) {
  // 保留横屏前景的高度，竖屏则直接补齐画布。用实际画面比例适配文件旋转和 UDP 输入。
  const landscape = `lt(ih,${height})`;
  const enabled = `enable='lt(h,${height})'`;
  return [
    `pad=${width}:'if(gte(dar,1),ih,${height})':(ow-iw)/2:(oh-ih)/2:black,setsar=1,split[front][back]`,
    // 只对背景居中裁切，在 108×192 上模糊和压暗后再放大。原生竖屏跳过这两步。
    `[back]crop=w='if(${landscape},max(2,round(ih*${width}/${height}/2)*2),iw)':h=ih,` +
      `scale=w='if(${landscape},108,iw)':h='if(${landscape},192,ih)':flags=area,` +
      `gblur=sigma=8:steps=2:${enabled},eq=brightness=-0.09:${enabled},` +
      `scale=${width}:${height}:flags=bilinear,setsar=1[canvas]`,
    "[canvas][front]overlay=x='if(lt(overlay_h,main_h),0,NAN)':y=(main_h-overlay_h)/2:eval=init",
  ].join(';');
}

function videoFilters({ width, height, fps }, sourceType) {
  // 按显示宽高比（包括非方形像素）等比缩放，取偶数尺寸。
  const w = `max(2,trunc(min(${width},${height}*dar)/2)*2)`;
  const h = `max(2,trunc(min(${height},${width}/dar)/2)*2)`;
  const canvas = height > width && sourceType !== 'test'
    ? portraitCanvas(width, height)
    : `setsar=1,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;
  return [
    `[0:V:0]fps=${fps},scale=w='${w}':h='${h}':flags=bilinear,${canvas},format=yuv420p,split[main][thumb]`,
    '[thumb]fps=1,scale=480:-2:flags=fast_bilinear,format=yuvj420p[preview]',
  ].join(';');
}

function output(destination, hlsDir) {
  if (destination) {
    return [
      '-f', 'flv', '-flvflags', 'no_duration_filesize', '-rw_timeout', '10000000',
      destination,
    ];
  }
  return [
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '4',
    '-hls_start_number_source', 'epoch',
    '-hls_flags', 'delete_segments+independent_segments+temp_file',
    '-hls_segment_filename', join(hlsDir, 'segment-%d.ts'), join(hlsDir, 'index.m3u8'),
  ];
}

// 所有参数均来自服务端验证过的任务。调用方以 spawn 启动，禁止拼接 shell 命令。
export function buildArgs({ source, profile, destination, hlsDir }) {
  const { fps, bitrateKbps } = profile;
  const separateAudio = source.type === 'test' || (source.type === 'file' && !source.hasAudio);
  const finite = source.type === 'file' && !source.loop;
  return [
    '-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-nostats', '-progress', 'pipe:3',
    ...inputs(source, profile),
    '-filter_complex', videoFilters(profile, source.type),
    '-map', '[main]', '-map', separateAudio ? '1:a:0' : '0:a:0', '-map_metadata', '-1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-g', String(fps * 2), '-sc_threshold', '0',
    '-b:v', `${bitrateKbps}k`, '-maxrate', `${bitrateKbps}k`, '-bufsize', `${bitrateKbps * 2}k`,
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-af', 'aresample=async=1000:first_pts=0' + (finite && source.hasAudio ? ',apad' : ''),
    // 有限素材始终随画面结束，避免静音源无限运行或短音轨截断画面。
    ...(finite ? ['-shortest'] : []),
    ...output(destination, hlsDir),
    '-map', '[preview]', '-an', '-c:v', 'mjpeg', '-threads:v', '1', '-q:v', '5',
    '-flush_packets', '1', '-f', 'image2pipe', 'pipe:1',
  ];
}
