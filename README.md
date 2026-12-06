# yt-dlp for Dopame OS

命令行下载器 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 的 Dopame OS 应用。窗口是本仓库写的页面，下载由随包的 CPython 运行 yt-dlp，转码使用随包的 ffmpeg。不是套在远程网站外面的壳。

## 原项目

- 地址：https://github.com/yt-dlp/yt-dlp
- 版本：标签 `2026.12.06`，提交 `8e2116f51251506f0f041f089695a375b528ed4b`
- 许可证：Unlicense。发布包说明见上游该标签的发布页。本仓库根目录的 `LICENSE` 是同一份 Unlicense，覆盖这里新增的界面和打包脚本
- 应用版本与上面的 yt-dlp 标签相同：`2026.12.06`

## 安装

验收时安装本应用并打开即可。不需要再安装 Python、ffmpeg、Deno 或 yt-dlp，也不需要改配置或在终端里执行命令。

开发者从源码构建（验收不需要这些步骤）：

```sh
bun install
acdev check
acdev build
```

`bun install` 会运行 `scripts/prepare.mjs`，按校验和下载 CPython、yt-dlp 发布包、ffmpeg 和 Deno。构建机需要能访问这些下载地址，以及 `curl`、`tar`、`xz` 和 `python3`。打好的包在 `.acde/`。`acdev build` 会提示后端大约 433 MB，这是解释器、ffmpeg 库和 Deno 的体积。

本包里的 Python、ffmpeg 和 Deno 都是 Linux x86_64（glibc）二进制。比赛验收的 Dopame OS 使用这一套。不要把同一份 `.acde` 拿去在 macOS 或 Windows 上跑这些二进制。

## 改了什么

没有改 yt-dlp 的 Python 源码。`scripts/prepare.mjs` 下载官方发布包 `yt-dlp.tar.gz`（校验和在 `UPSTREAM.json`），用随包的 CPython 执行 `pip install --no-deps`。依赖版本钉在 `python/requirements.txt`，对应上游 `pyproject.toml` 里 `pin` 这一组（不含 `curl-cffi`）。

新增的是界面和后端：

- `index.html`、`src/main.js`、`src/actions.js`：粘贴地址、列出格式、下载、历史和队列
- `src/server.js`、`src/engine.js`：用随包的 `python3 -m yt_dlp` 做 `-J` 和下载，把进度送给页面
- 下载目录是应用数据目录里的 `downloads/`，也就是后端的 `ACDE_APP_DATA/downloads`。历史、设置、队列、yt-dlp 缓存和 Deno 缓存也在这个数据目录里，不写安装目录
- 启动参数包含 `--ignore-config`，不读取用户主目录里的 yt-dlp 配置
- 只接受 `http` 和 `https`。`file:` 和其他协议会在页面上显示错误
- 播放列表地址会失败并提示改贴单条视频。核心清单是单条视频
- 片段下载先由 yt-dlp 下完整文件，再用随包的 ffmpeg 在本地裁成 MP4。不依赖对方服务器的 HTTP Range
- `src/actions.js` 用 `acde:actions` 登记总管可调用的操作

## 服务

随包带的：

- CPython 3.13.18（Astral `python-build-standalone` `20261201` 的 `x86_64-unknown-linux-gnu` `install_only_stripped`）。校验和在 `scripts/prepare.mjs`
- yt-dlp `2026.12.06`，以及 `python/requirements.txt` 里的 brotli、certifi、charset-normalizer、idna、mutagen、pycryptodomex、requests、urllib3、websockets、yt-dlp-ejs `0.9.0`
- FFmpeg `n8.1.4-3-gdda796fddf`（FFmpeg-Builds `autobuild-2026-12-05-12-43` 的 `linux64-gpl-shared-8.1`）。含 `libmp3lame`、`libx264` 和 AAC。`ffmpeg` 与 `ffprobe` 在 `runtime/ffmpeg/bin`，库在 `runtime/ffmpeg/lib`，许可证在 `runtime/ffmpeg/LICENSE.txt`。这是 GPL 构建，作为独立进程调用，没有链进本应用
- Deno `2.9.8`（`x86_64-unknown-linux-gnu`，MIT，https://github.com/denoland/deno/blob/v2.9.8/LICENSE.md）。yt-dlp 用 `--js-runtimes` 指向它。YouTube 一类站点的播放器脚本可能会用到；本环境没有用它成功打开过 YouTube，见「已知问题」
- 随包测试页：`runtime/fixture/page.html` 和 `page2.html`，以及 prepare 用随包 ffmpeg 生成的 `clip.mp4`（约 8 秒）和 `clip2.mp4`。页面源文件在 `fixtures/`。后端在 `127.0.0.1` 的临时端口上提供这些文件，只给本机的 yt-dlp 读取

现场安装的：无。

页面用 `fetch('/api/...')` 访问本应用的后端。后端再拉起 `python3 -m yt_dlp`。验收环境能访问外网时，yt-dlp 直接请求用户粘贴的地址。没有别的数据库或要在现场安装的服务。

## 核心功能怎么验

打开应用。界面语言跟随系统：下面每条都写了英文和中文按钮名。错误显示在页面上方的提示里，不会弹浏览器告警框。

开发机上可以用随包测试页把下面四步走完，不需要外网。验收环境能上网，用一条真实的视频地址走同一套按钮即可。本仓库在开发时另外用网络地址核对过的范围写在每条下面，没有测过的不写成已经测过。

1. 粘贴地址并列出标题和格式。点「Use bundled test page / 使用随包测试页」，地址栏会填上随包测试页。再点「List formats / 列出格式」。标题应以 `Bundled test clip` 开头（yt-dlp 的通用提取器会写成 `Bundled test clip (1)`），格式列表里至少有一条 `mp4`。这一步走的是 `yt-dlp -J`。开发时还对 `https://filesamples.com/samples/video/mp4/sample_640x360.mp4` 执行过 `-J`，标题是 `sample_640x360`，格式 1 条，并实际下载了该文件。该样片只有视频轨、没有音轨。
2. 带进度的下载。在上一步之后点「Download / 下载」。进度条和它下面的文字会更新；很小的文件可能很快到 100%。完成后状态行出现下载完成，历史记录里出现这一条。开发时对随包测试页和上面的 filesamples 地址都下过视频文件，进度输出由 yt-dlp 的 `--newline --progress` 解析。
3. 只下载音频并得到 MP3。地址仍用随包测试页（它带 AAC 音轨），点「Download MP3 / 下载 MP3」。历史记录里出现 `.mp3`。点该条的「Open … / 打开 …」，下面的音频控件可以播放。开发时还把 `https://www.w3schools.com/html/mov_bbb.mp4` 用随包 ffmpeg 转成了 MP3，ffprobe 看到的编码是 `mp3`、比特率 128 kbps。不要用上面的 filesamples 样片测 MP3，它没有音轨，yt-dlp 会报无法取得音频编码。
4. 从历史记录打开以前的文件。点历史记录里的「Open <标题> / 打开 <标题>」。视频出现在 Player / 播放 区域，音频出现在音频控件里。完全退出应用再打开，同一条还在，再次打开仍能播放。把 MP3 比特率改成别的档再退出，重新打开后下拉框仍是改过的值。文件在 `ACDE_APP_DATA/downloads/`，列表在同目录上一级的 `history.json`。

离线时不要把随包测试页的结果写成一次外网下载。外网下载只有在地址确实是外网、并且页面没有报错时才算完成。

开发者可以在构建之后运行 `bun scripts/verify-core.mjs`。它用随包测试页检查列出格式、下载、MP3、片段、队列、取消、以及重启后历史和比特率还在。验收不需要跑这个脚本。

## 新功能

- 按起止秒裁片段。填写「Clip start / 片段开始」和「Clip end / 片段结束」，点「Download clip / 下载片段」。开发验证：随包测试页全长约 8 秒，裁 1 到 3 秒后 ffprobe 时长约 2 秒，短于整段。成品是 MP4。yt-dlp 会先把整段下到数据目录，再由 ffmpeg 裁切并删掉整段临时文件。
- 下载队列。在「Queue / 队列」里每行一条地址，选 Video 或 MP3，点「Add to queue / 加入队列」，再点「Start queue / 开始队列」。一次只跑一条。队列写在数据目录的 `queue.json`。开发验证：随包的两个测试页都进入 `done`。应用在某条还在下载时被关掉，该条会变成 `interrupted`，其余 `pending` 还在；点「Retry / 重试」可把失败或中断的条目放回等待。
- 取消正在进行的下载。下载过程中点「Cancel download / 取消下载」。开发验证：限速下载能收到进度回调，取消后进程结束，历史记录里不会多一条已完成文件。
- 记住 MP3 比特率。下拉框有 128、192、320 kbps，改动后立即写入 `settings.json`。开发验证：设成 `128K` 后重启进程，读回来仍是 `128K`；用 `128K` 转出的 MP3，ffprobe 比特率为 128 kbps。默认是 192 kbps。

## 总管

总管能操作。控件都是带文字的原生按钮、输入框和选择框：

- 地址框的标签是 “Video URL / 视频地址”
- “List formats / 列出格式”、“Use bundled test page / 使用随包测试页”
- “Download / 下载”、“Download MP3 / 下载 MP3”、“Download clip / 下载片段”、“Cancel download / 取消下载”
- 格式用单选按钮，名字是 `format`
- 历史记录里每条的按钮文字是 “Open <标题> / 打开 <标题>”
- 进度条是 `role="progressbar"`。错误在 `role="alert"` 里，状态在 `role="status"` 里

总管能调用。声明在 `acde.config.jsonc` 的 `actions`，处理函数在 `src/actions.js`。窗口打开后这些调用才可用。`download_video`、`download_audio` 和 `start_queue` 是长时间操作：`progress` 的 `done` 是 0 到 1 的比例，文字里是百分比和速度。

- `list_formats`：对应列出标题和格式
- `download_video`：对应带进度的下载，可选 `formatId`、`startSeconds`、`endSeconds`
- `download_audio`：对应 MP3，可选 `bitrate`
- `list_history` 和 `open_download`：对应历史记录和在窗口里打开
- `cancel_download`：取消当前下载
- `add_to_queue`、`list_queue`、`start_queue`：队列
- `set_mp3_bitrate`：保存比特率

## 已知问题

- 只打包了 Linux x86_64 的 Python、ffmpeg 和 Deno
- 没有在 Dopame OS 客人机里安装过这个包。开发时用 `acdev check`、`acdev build`、`bun scripts/verify-core.mjs`，并用无头 Chrome 打开构建产物里的页面，对构建出的后端走通了测试页的列出格式、下载和打开
- YouTube 测试视频 `https://www.youtube.com/watch?v=BaW_jenozKc` 在本环境返回 `This video is unavailable`。不能把 YouTube 写成已经测通。Deno 已随包，供需要 JS 运行时的站点使用；站点改版后，这个钉死的 yt-dlp 版本可能失败
- 没有打包 `curl-cffi`，也没有做登录 Cookie。需要浏览器模拟或登录的站点不在核心功能里
- 播放列表不会整表下载
- 正在下载时关掉应用，这一次下载不会记成成功。已完成的文件、历史、比特率和仍在等待的队列会留下
- 片段下载会先下完整文件再裁切，目标站点按流量计费时会用掉整段的流量
- 后端大约 433 MB。`acdev build` 会对此给出警告

## AI 工具

Cursor 云端代理（模型 Grok 4.7）。实现、打包脚本和本说明由该代理编写。没有使用其他 AI 工具。
