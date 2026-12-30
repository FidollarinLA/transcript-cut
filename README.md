# 文字剪视频

在本机用转写稿粗剪视频。点一句，复听，剪掉口误、重复和停顿，再导出新的 MP4 和同步 SRT。画面和声音留在这台机器上，不上传。

[![Check](https://github.com/FidollarinLA/transcript-cut/actions/workflows/check.yml/badge.svg)](https://github.com/FidollarinLA/transcript-cut/actions/workflows/check.yml)
[MIT](LICENSE)

本机编辑器 · 句段粗剪 · 包名 `FidollarinLA/transcript_cut` · 尚未发布到 Mooncakes

## 为什么用它

采访、课程和录屏的第一刀，通常是删掉口头禅、重复句和长停顿。文字剪视频把这件事做成一个本机编辑器：转写稿就是时间轴，剪辑计划用微秒半开区间计算，导出时画面和字幕一起重排。

它适合单条素材的粗剪。不做词级切点，也不做多机位。

## 界面

下面五张图都来自同一次内置样例：Linux 云端 Chrome 打开仓库自带的 12 秒合成片（FFmpeg `testsrc2` 画面和 440 Hz 测试音）。这不是 Windows、触控或真实 Whisper 验收。

空编辑器。还没有视频时，预览区和转写稿会说明下一步。

![空编辑器，浅色主题](docs/ui-empty-light.png)

打开样例后点中「呃。」。播放头停在这句，起点和终点填好，时间轴标出当前选区。

![选中一句并填入起止，浅色主题](docs/ui-selected-light.png)

同一句在编辑器自己的深色主题里。预览区保持深色。

![选中一句并填入起止，深色主题](docs/ui-selected-dark.png)

剪掉这句口头禅之后，成片预计从 12 秒变成 10 秒，该行标成已剪除，保存项目旁出现「未保存」。

![剪掉口头禅之后，浅色主题](docs/ui-after-cut-light.png)

导出完成后可以下载 MP4 和 SRT。导出不等于保存项目。

![导出完成，可以下载 MP4 和 SRT](docs/ui-export-light.png)

## 快速开始

需要 Node.js 22+、MoonBit（已验证 `moonc v1.0.0-rc3+59b6157b9` / `moon 0.1.20261218`）和带 `libx264` 的 FFmpeg / ffprobe。自动转写另需 `whisper` 滤镜；日常剪样例不需要它。

```bash
curl -fsSL https://cli.moonbitlang.com/install/unix.sh | bash -s '1.0.0-rc3+59b6157b9'
export PATH="$HOME/.moon/bin:$PATH"

node scripts/build.mjs
node server/index.mjs
```

也可以用 `npm run build` 和 `npm start`。浏览器打开 <http://127.0.0.1:4317>，然后：

1. 点 **打开样例**。样例字幕在 [`tests/demo.srt`](tests/demo.srt)，画面和声音由本机 FFmpeg 合成，不带第三方素材。
2. 点一句，再点 **复听**。
3. 点 **剪掉区间**。顶部状态条会写明刚才剪了什么，成片预计时长跟着变。
4. 点 **导出成片**，下载 MP4 和 SRT。

Windows 资源管理器可以双击 **启动文字剪视频.cmd**。服务就绪后会打开浏览器；请保持启动窗口开着。

不开浏览器时，可以用命令行检查字幕、列出建议，或按剪点写出成片字幕：

```bash
moon run cmd/main --target js -- check tests/demo.srt
moon run cmd/main --target js -- suggest tests/demo.srt
moon run cmd/main --target js -- cut tests/demo.srt 2 4
```

预期输出在 [`examples/cli/`](examples/cli/)。坏字幕返回非零退出码，并写明第几行。命令行不调用 FFmpeg。

导入自己的文件时，使用一条 H.264 视频轨、一条 AAC 音频轨、起点为 0 秒的 MP4，再配一份时间对齐的 UTF-8 SRT 或 WebVTT。时间码毫秒可以是 1 到 3 位，按整数毫秒读取，例如 `,40` 是 40 毫秒。条目之间多出来的空行可以导入。坏字幕会写明第几行。也可以把 MP4、SRT、WebVTT 或项目 JSON 拖进窗口。若手头是 WebM、OGV 或其他当前探测会拒绝的视频，点 **转换并导入**，由本机 FFmpeg 转成上述 MP4 后再打开剪辑。一次只处理一条素材。

## 剪的时候

- 点一句就定位到原片，并填入半开的起点和终点。按住 Shift 可连续选多句。选中或点复核条的 **定位** 时，对应句会滚进转写稿。
- **设为起点** / **设为终点**，以及 `I` / `O`，把当前位置写入起止。不合法时状态条说明原因，输入框保持原样。
- 时间轴标出当前选区。点时间轴上的一段，按落点停在这一段里面。
- **建议剪点** 用文字徽标区分口头禅、重复句和长停顿。点一条会复听并填入选区，由你决定是否剪掉。可改停顿阈值、留白和口头禅词表；**采纳当前列表** 一次剪掉当前列出的建议，撤销一次全部恢复。改规则不会自动剪。
- 勾选 **跳过剪除段** 可按粗剪结果预览。撤销、重做和修正文字都写进同一条历史。
- 有未保存剪辑时，**保存项目** 旁会显示「未保存」。替换视频、字幕、项目或离开页面会先确认。导出成片不会清掉这个提示。
- 导出后若继续剪辑，下载区会标成上一版，旧链接不再当作当前成片。
- 切点截断某句时，复核条说明该句已从成片字幕略去，并可用 **定位** 回到原片时间。

快捷键：空格 / `K` 播放，`J` / `L` 或左右方向键步进 1 秒，`Ctrl+Z` / `Ctrl+Y`（macOS 用 Cmd）撤销和重做，上下方向键选句，`Delete` 剪掉当前选区，`Esc` 取消选区，`?` 打开说明。输入框和弹窗打开时不触发这些键。

## 边界

- 只做单条素材、句段级粗剪。没有词级切点，没有多机位、多音轨混音或批量处理。
- 剪辑媒体限于一条 H.264 和一条 AAC、起点为 0 秒的 MP4。时长不超过 1 小时，帧率不超过 60 fps，编码宽高为偶数。非零起点会被拒绝并提示转码。固定帧率和变帧率都可以导入。导出先按帧时标映射保留段，切点落在帧间隙时仍对齐原时间轴；间隙里仍在显示的画面会铺满保留区间。变帧率成片按 60 fps 写出，固定帧率素材保持源片帧间隔。
- **转换并导入** 在本机把当前探测拒绝、但带一条视频轨和一条音轨的文件转成上述 MP4，再打开。服务仍只监听 `127.0.0.1`。这不是批量转换。
- `duration_us` 是容器时长，单位是 Int64 微秒。区间是半开的 `[start, end)`。
- 一次导出最多 100 个保留段，每段至少约一帧。截断的字幕会从成片 SRT 里略去。
- 编辑器只监听 `127.0.0.1`。任务文件在系统临时目录，下载后自行保留。

## 自动转写

可选。确认 `ffmpeg -hide_banner -h filter=whisper` 能看到滤镜，再把 `WHISPER_MODEL` 指到你自己的 GGML 模型。仓库不附带模型，也不附带真人采访素材。没有模型时，按钮会提示改用 SRT。

无模型的浏览器冒烟只证明合成样例上的剪辑流程。它不是真实 Whisper、Windows 或触控验收。设置 `WHISPER_TEST_INPUT` 和 `WHISPER_MODEL` 时，测试才会转写指定的本地样本。

## 架构

页面和接口都由 `server/index.mjs` 提供。剪辑计算只有一条路径：

`web/app.js` 收集选区、字幕和撤销历史，调用 `web/edit-core.js` 的 `calculateEdit(dispatch, …)`。那里把 Int64 微秒换成十进制字符串，再交给静态 `/core.js` 里的 MoonBit `dispatch` 做 JSON 往返。返回剪辑计划、重排字幕和三类建议。

`server/index.mjs` 在导出前用同一条 `web/edit-core.js`，加上构建产物 `_build/js/.../core.js`，核对计划。导入 SRT 或 WebVTT 时，同一份 JS 里的 `parse_subtitles` 读出句段。导出校验和 FFmpeg 滤镜文本也由这份核心生成。`scripts/build.mjs` 把 `core/` 编成这份 JS。

`js` 和 `wasm-gc` 是核心库和 CI 的检查、测试目标。正在使用的编辑器加载的是 JS `dispatch`，不是浏览器里的另一套 WASM 运行时。

![本机结构：web 经 edit-core.js 调用 core，server 只监听 127.0.0.1](docs/architecture-overview.svg)

导出和自动转写是单独的作业。接口仍返回 `progress` 0 到 1（完成时为 1）以及真实的 `stage`。`#job-banner` 只写阶段和不确定等待，不显示百分比。保存、恢复、错误和复核写在 `#status`。

![编辑请求与任务阶段分别回到界面和任务条](docs/architecture-edit-job.svg)

核心库的函数列表在 [docs/core-api.md](docs/core-api.md)。

和同类工具的差别：相对命令行批切，这里有浏览器里的时间轴、预览、撤销和键盘粗剪；相对通用多轨时间轴，这里只做单素材的半开区间规划和 SRT 重排。剪辑规则在 MoonBit `core/` 里，不在页面里另写一套。

## 验证

CI（[`.github/workflows/check.yml`](.github/workflows/check.yml)）会跑格式检查、`js` 与 `wasm-gc` 的 check、test 和 build、最小示例，以及媒体测试和无模型浏览器冒烟。macOS 与 Windows 另跑核心检查。

```bash
export PATH="$HOME/.moon/bin:$PATH"
moon fmt --check
moon check --target js --deny-warn
moon check --target wasm-gc --deny-warn
moon test --target js
moon test --target wasm-gc
moon run examples/minimal --target js
moon run examples/minimal --target wasm-gc
npm test
```

浏览器冒烟另需 `PLAYWRIGHT_MODULE` 和 `CHROME_BIN`，然后运行 `node tests/browser.mjs`。CI 锁定 `playwright-core@1.62.1`。日常启动不安装 npm 依赖。

## 作为 MoonBit 库使用

模块发布到 mooncakes.io 之后，可以在另一个 MoonBit 项目里加入依赖并调用剪辑核心：

```bash
moon add FidollarinLA/transcript_cut@0.2.0
```

在使用它的包的 `moon.pkg` 中导入：

```moonbit
import {
  "FidollarinLA/transcript_cut/core",
}
```

然后按半开微秒区间计算剪辑计划，例如在 6 秒容器上剪掉 `[1s, 3s)`：

```moonbit
///|
fn main {
  try {
    let history = @core.History::new().apply(
      @core.Operation::cut(1000000L, 3000000L),
    )
    let result = @core.plan(
      6000000L,
      [{ id: "kept", start_us: 4000000L, end_us: 6000000L, text: "保留" }],
      history,
    )
    let plan = result.plan
    println(
      "kept \{plan.kept.length()} segments, output_duration_us=\{plan.output_duration_us}",
    )
  } catch {
    @core.Invalid(message) => println("invalid plan: \{message}")
  }
}
```

仓库里的 `examples/minimal` 是同一调用方式的完整例子。发布前，这个模块还不能从 mooncakes.io 安装。

## 许可和发布状态

[MIT](LICENSE)。`moon.mod` 里的包名是 `FidollarinLA/transcript_cut`。这个仓库还没有执行 `moon publish`。
