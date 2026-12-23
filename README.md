# Live Studio 直播推流服务

用 FFmpeg 推送视频文件、测试信号或数字人实时音视频。工作台可以向平台推送 RTMP(S)，也可以生成 HLS 供自带的竖屏直播间播放。直播间支持评论、点赞和可选的 3D 看车展厅。

**服务启动后默认不开播。** 在公网部署时，观众免登录访问 `/`，管理员登录 `/admin/` 后开播。观众端自动播放最近启动且已生成分片的 HLS 任务，包括测试信号。请在本机完成素材和音画测试。

Node.js 提供 HTTP 控制台、任务管理和进程监控。每个运行中的任务对应一个 FFmpeg 进程。数字人渲染器通过本机 UDP 端口接入，项目提供模拟输入示例。

```text
测试信号 ──────────────┐
视频文件 ──────────────┼─→ FFmpeg ──┬─→ 直播间 HLS 或 RTMP(S) 直播平台
数字人 → MPEG-TS / UDP ┘             ├─→ JPEG 监看图
                                    └─→ 编码进度 → Node.js → 控制台
```

## 本机快速体验

需要 Git、Node.js 22+ 和带 libx264、AAC、MJPEG、lavfi、HLS 及 RTMP 的 FFmpeg。确保终端可以运行 `ffmpeg -version`，也可以用环境变量 `FFMPEG_PATH` 指定可执行文件的绝对路径。

```sh
git clone --recurse-submodules https://github.com/songyancui/live-studio.git
cd live-studio
npm ci
npm start
```

只体验推流和直播间可省略 `--recurse-submodules`。若要补装 3D 展厅，在项目目录执行 `git submodule update --init --recursive`，然后重启服务。未安装时直播间自动隐藏小钥匙。

首次克隆且未配置管理员时，打开 [推流工作台](http://127.0.0.1:8787/)，选择「测试信号」和「本地预览」，点击「开始预览」。再打开 [观众直播间](http://127.0.0.1:8788/)，等待首个分片生成，点击扬声器收听提示音。此模式无需登录，仅用于可信单机开发。

工作台监看图每秒更新一次。支持原生 HLS 的浏览器还可点击「有声播放」。在免登录的本机开发模式下，可以复制工作台 HLS 地址到本机 VLC 打开。

- **文件直播**　上传视频或将文件放到 `DATA_DIR` 下的 `media/` 目录（默认 `.data/media/`）后刷新页面。支持 MP4、M4V、MOV、MKV、WebM、FLV、TS。网页单个文件上限 1 GiB，同名拒绝覆盖。默认循环，缺少音轨时补静音。
- **平台推流**　选择「新建任务」或「复制配置」，在「RTMP 推流」中填入平台提供的完整 RTMP 或 RTMPS 地址，含推流码和签名。确认画面方向、画质后启动。复制配置不会复制密钥。请在平台侧确认收流与开播状态。
- **停止任务**　从「任务列表」打开对应任务，点击停止。关闭浏览器不会停止推流。服务进程收到 Ctrl+C 或 SIGTERM 时会回收任务及 HLS 临时文件。

## 启用管理员登录

先停止正在运行的开发服务。在 macOS 或 Linux 的项目目录中执行以下命令。

```sh
npm run init:admin
npm run site
```

初始化命令创建 `config/admin.json`，其中包含账号 `admin` 和随机密码。请在本机私下查看并妥善保管。命令不会打印密码或覆盖已有文件。配置目录权限须为 `0700`，文件权限为 `0600` 或 `0400`，两者均由运行进程的账号持有。配置文件不能使用符号链接或硬链接。

| 模式 | 观众入口 | 管理入口 |
| --- | --- | --- |
| 本机开发，未配置管理员的 `npm start` | `http://127.0.0.1:8788/` | `http://127.0.0.1:8787/`，免登录 |
| 本机验证登录，`npm run site` | `http://127.0.0.1:8788/` | [http://127.0.0.1:8788/admin/](http://127.0.0.1:8788/admin/) |
| 配置 HTTPS 反向代理的站点 | `https://live.example.com/` | `https://live.example.com/admin/` |

存在 `config/admin.json` 或设置了 `ADMIN_CONFIG`、`PUBLIC_ORIGIN` 中任一项时，`npm start` 也会启用登录。可用 `ADMIN_CONFIG` 指定另一份配置的绝对路径。站点模式下若配置缺失或无效，启动会失败。未启用登录时，可以用 `npm run studio` 和 `npm run room` 分别启动工作台与直播间。

进入 `/admin/` 登录，在工作台选择「视频文件」并上传素材，选择「直播间 HLS」，确认内容可以公开后点击「开始直播」。点击「停止直播」可停止当前任务。要让直播间回到未开播状态，需停止所有 HLS 任务。**退出登录或关闭页面不会停止任务。** 会话保存在内存中，有效期 8 小时，点击「退出」会撤销当前会话。服务重启后需要重新登录。

## 公网部署

观众端和管理端共用一个 HTTPS 站点。Nginx 只需把请求转发到 `127.0.0.1:8788`（`ROOM_PORT`），完整保留 `/admin/` 前缀。工作台另用 `127.0.0.1:8787`（`PORT`）处理内部请求，直接访问会收到 403。两个 Node.js 端口都只绑定回环地址，无需对外开放。

1. **准备应用和依赖。** 参照 [systemd 模板](deploy/live-studio.service.example) 放置应用、Node.js 和 FFmpeg，或修改模板中的路径。在应用目录执行 `npm ci --omit=dev`。仅复制应用代码和需要的展厅资源，排除开发机上的 `config/`、`.data/` 和 `.local/`。
2. **部署密码摘要。** 在已完成初始化的开发机项目目录中执行下方命令。若输出文件已存在，请换用新文件名。将生成的 `config/admin.hash.json` 通过安全通道安装到服务器的 `/etc/live-studio/admin.json`，限制为仅 root 可读。模板通过 systemd 凭据将摘要提供给服务，服务器无需保存明文密码。修改密码后重新导出、替换服务器摘要并重启服务。

   ```sh
   (set -C && umask 077 && node scripts/init-admin.mjs --export-hash > config/admin.hash.json)
   ```

3. **配置域名和 HTTPS。** 将两个模板中的 `live.example.com` 替换为同一域名。服务的 `PUBLIC_ORIGIN` 使用完整 HTTPS 来源，例如 `https://live.example.com`，不带路径和末尾斜线。为 [Nginx 模板](deploy/nginx.conf.example) 配置证书及私钥路径。反向代理需覆盖 `Host`、`X-Real-IP` 和 `X-Forwarded-Proto`，关闭 SSE 响应缓冲，并为上传路径单独放宽请求体限制。
4. **启动并验证。** 安装服务单元和站点配置，加载 systemd 单元，启动服务，确认 `nginx -t` 通过后重载 Nginx。用未登录的浏览器打开 `/` 应显示未开播，访问 `/admin/` 应出现登录表单，访问 `/admin/api/health` 应返回 401。登录后再检查工作台中的 FFmpeg 状态。

模板将 `DATA_DIR` 设为 `/var/lib/live-studio`，限制同时运行 1 个任务，并设置 CPU、内存上限。按实际画质与机器负载调整。若要自定义直播间标题和频道名，可在 `/etc/live-studio/room.env` 中设置 `ROOM_TITLE` 和 `ROOM_CHANNEL`。**保持 `LIVE_FILE` 未设置，可避免服务重启时自动开播。**

## 观众直播间

如果需要随服务启动自动开播，先上传视频，再停止服务并按下面的示例重启。将 `demo.mp4` 换成素材库中的文件名。`LIVE_FILE` 在开发和站点模式下都会自动启动 1080 × 1920 竖屏循环 HLS 任务。

```sh
LIVE_FILE='demo.mp4' ROOM_TITLE='沉浸式看车体验' ROOM_CHANNEL='汽车体验馆' npm start
```

- 观众端展示最近启动且已经产生分片的本地 HLS 任务。新任务开始输出后自动切换。多个任务并行时，停止最新任务会回到上一条仍在运行的直播。RTMP 外推任务没有本地 HLS 分片，不会出现在这个页面。
- 直播间采用竖屏布局，进入后静音接入实时画面，点击扬声器收听原声。观众无法暂停或拖动进度。双击画面点赞，底部可以发消息、分享或发送互动表情。右上角菜单可修改昵称、开关弹幕、清屏或全屏。循环由推流端控制，观众端无素材及循环设置。
- 观众端使用 SSE 同步评论、点赞和当前连接数，打开两个标签页即可联调。人数按连接统计。每个直播任务在内存中保留最近 50 条消息，切换任务、下播或重启会清空。昵称、弹幕偏好和关注状态仅保存在观众浏览器中。
- 分享按钮复制当前站点的观众首页地址。本机地址只在本机有效。站点模式下，工作台复制的 `/admin/hls/…` 监看地址需要登录。对外分享请使用观众首页 `/`。

### 小钥匙与 3D 看车

开播后点击评论框左侧的金色小钥匙即可进入展厅。拖动车身旋转，滚轮或双指缩放。可切换视角、车漆和车灯，独立开合五扇车门。直播缩成页面内的竖屏悬浮窗，拖动可移位，扬声器可开关原声。点击小窗、点「返回直播」、按 Esc 或用浏览器后退都可以回到直播间。

示例车型为理想 MEGA Home 2026 款七座展示模型，外形、内饰和车门运动供交互演示用。切换直播源不会自动更换车型。模型与环境贴图只在进入展厅时加载，浏览器需支持 WebGL 2。直播和悬浮窗共用一个播放器与一条聊天连接，退出展厅时销毁 3D 页面。

展厅页面位于 `room/showroom/index.html`，模型、海报、环境贴图和查看器通过 [mega-home-3d](https://github.com/songyancui/mega-home-3d) 子模块固定在 `room/showroom/assets/`。替换模型时要同步更新与之匹配的查看器。观众服务只开放展厅白名单内的文件，`.gz` 由查看器自行解压。

## 接入数字人

1. 在本机开发工作台选择「实时输入」，保留端口 `23000`，选择「竖屏 9:16」和「本地预览」，开始预览。
2. 在项目目录另开终端，运行下方命令。它持续发送竖屏动态测试图和提示音，用于模拟数字人的音视频输出。按 Ctrl+C 停止发送。

   ```sh
   npm run demo:avatar -- 23000
   ```

3. 用真实渲染进程替换模拟发送器。由上游完成文本转语音、口型驱动、画面生成和音画同步，持续向 `udp://127.0.0.1:23000?pkt_size=1316` 发送 MPEG-TS。推荐 H.264 视频、AAC 48 kHz 双声道音频，单调递增时间戳，每 1 至 2 秒一个关键帧。没有台词时也应持续发送静音和待机画面。
4. 检查音画后停止本地预览，使用相同端口新建 RTMP 推流任务。每个端口同时仅允许一个接收任务。若后续改成远端 GPU 渲染，需另接收跨机传输的媒体流并转给本机 UDP 输入。当前服务只监听本机。

## HTTP API

下方示例使用免登录的本机开发模式，需要 `curl` 和 `jq`。创建任务的请求体为 JSON，返回 `{"stream":{...}}`，HTTP 201 表示任务已创建。等待 `stream.status` 变成 `running` 并观察 `metrics.frame` 是否持续增长。编码开始只反映本机状态，平台侧是否已对观众可见需要另行确认。

```sh
base=http://127.0.0.1:8787
id=$(curl -fsS "$base/api/streams" -H 'Content-Type: application/json' \
  -d '{"name":"数字人联调","source":{"type":"udp","port":23000},"profile":"720p","orientation":"portrait","destination":null}' \
  | jq -r '.stream.id')

curl -fsS "$base/api/streams/$id" | jq .stream
# 在本机有输入并生成首个 HLS 分片后，可访问下方播放地址
echo "$base/hls/$id/index.m3u8"
# 联调结束后执行
curl -fsS -X POST "$base/api/streams/$id/stop"
```

| 字段 | 取值 |
| --- | --- |
| `name` | 必填，1 至 60 个字符 |
| `source` | `{"type":"test"}`、`{"type":"file","file":"演示.mp4","loop":true}` 或 `{"type":"udp","port":23000}` |
| `profile` | `360p` 25 FPS / 800 kbps，`720p` 25 FPS / 2500 kbps（默认），`1080p` 30 FPS / 4500 kbps |
| `orientation` | 默认 `portrait` 竖屏（9:16），可显式选择 `landscape` 横屏（16:9）。横片转竖屏时保留完整画面，上下用同源模糊背景补齐 |
| `destination` | 省略或 `null` 生成本地 HLS，传入完整 RTMP(S) URL 则向平台推流。两种模式都能读取监看图 |

输出使用 H.264、两秒 GOP 和 AAC 128 kbps。HLS 列表保留最近四个约两秒的分片，供监看使用。手动停止会清理分片。单次播放自然结束后保留最后的滚动窗口，直到任务重启、删除或服务关闭。

站点模式下，下表工作台路径统一加上 `/admin` 前缀，例如 `/admin/api/streams`。用 `POST /admin/login` 提交包含 `username` 和 `password` 的 `application/x-www-form-urlencoded` 表单，登录成功后返回 303，后续管理请求须携带会话 Cookie。所有写请求（含登录和退出）须带与站点匹配的 `Origin`。提交 `POST /admin/logout` 可退出。观众端的 `/api/room`、`/api/events` 以及当前直播的播放地址保持公开，根路径下没有任务管理或上传接口。

| 方法 | 工作台路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | FFmpeg 版本、可用画质和并发限制 |
| GET / PUT | `/api/media` / `/api/media/:filename` | 列出文件 / 上传 URL 编码文件名的原始二进制内容，需 Content-Length |
| GET / POST | `/api/streams` | 获取任务列表 / 创建并启动 |
| GET / DELETE | `/api/streams/:id` | 查看任务、进度、最近 50 条日志 / 删除非运行任务 |
| POST | `/api/streams/:id/stop` 或 `/api/streams/:id/start` | 停止或重新启动现有任务 |
| GET | `/api/streams/:id/preview.jpg` | 最近一张监看图 |
| GET | `/hls/:id/index.m3u8` | 本地预览播放列表，首段生成前返回 404 |

## 运行边界

- 本机开发模式允许本机进程操作工作台。联网部署请使用带管理员登录的站点模式。站点使用单个管理员账号，登录失败按来源 IP 限流。HTTPS 模式会话 Cookie 使用 `Secure`、`HttpOnly` 和 `SameSite=Strict`，路径限定为 `/admin/`。
- 推流地址保留在内存中，API 和任务日志不返回完整地址。FFmpeg 运行时本机进程参数中可以看到推流地址，请使用可信宿主机。请勿把推流码写进任务名、脚本、Git 或日志。
- 任务及事件仅保留到服务退出，最多 50 条任务。上传的素材保留在磁盘。应用默认 `PORT=8787`、`ROOM_PORT=8788`、`DATA_DIR=.data`、`MAX_STREAMS=3`。端口须互不相同。并发能力取决于机器和画质，尚未做持续压测。
- 非正常退出后按 1、2、4 秒退避重试，连续稳定运行 60 秒后重置计数。实时输入首次等待 45 秒，编码连续 20 秒无新帧会重启。重试会重新打开输入，文件会从头开始播放，直播中断期间没有兜底画面。
- 面向多人协作或正式直播，建议按需要增加分角色权限、平台目标白名单、任务持久化、密钥托管、监控告警和断流时的备用音视频源。

## 验证

```sh
npm test                # 参数、输入限制、画质和编码单元测试
npm run smoke:rtmp      # 临时 RTMP 收流、H.264 / AAC 数据包、断线恢复、停止
npm run smoke:inputs    # 视频上传、循环、短片尾段、实时输入、HLS 解码和音轨检查
npm run smoke:room      # 双观众互动、HLS 分片、下播及接口隔离
npm run smoke:site      # 未开播首页、管理员登录与退出、会话属性、跨源写入和端口隔离
```

集成测试通过本机随机端口和临时目录运行，无需直播平台账号或推流码。`smoke:site` 生成临时管理员配置，在本机模拟 HTTPS 反向代理请求。实际域名、证书和反向代理配置需要在部署后单独验证。

## 许可与资源

Live Studio 原创代码采用 [MIT 许可](LICENSE)。3D 展厅子模块及其素材独立维护，不包含在本仓库的 MIT 授权中。查看器中的 Three.js、fflate 和 Meshopt 许可声明保留在其打包文件内。HLS.js 由 npm 安装，FFmpeg 由使用者提供。直播源视频、运行数据、日志和推流凭据不随代码发布。
