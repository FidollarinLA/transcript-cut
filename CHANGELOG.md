# 版本说明

当前模块名仍是 `local/transcript_cut`，版本 `0.1.0`。在作者确认官方 Mooncakes 名称之前，不要执行 `moon publish`。

## 0.1.0（未发布到注册表）

面向其他 MoonBit 项目复用的剪辑核心，已验证 `--target js` 与 `--target wasm-gc`。

- 浅色界面改为中性底和白卡片，顶栏和页面不再用绿色；强调色改为蓝色。预览画面仍是深色。不改剪辑和导出行为。
- 剪掉之前，选区旁只读显示若剪掉后的成片时长和少掉的时长，不改当前剪辑。导出完成后，剪辑状态留在 `#status`，下载区写明导出成片不等于保存项目。打开「跳过剪除段」后，手动 seek 进剪除段会跳到该段终点。
- 选中一句后，「复听」和「剪掉区间」停在窗口底部，短窗口和窄屏滚动时仍看得到。预览里的「打开样例」与顶栏按钮做同一件事。复听仍可选。
- 剪掉区间后，预览画面上直接写出被剪区间和成片少掉的时长；时间轴上的剪除段画在选区高亮上面。
- 用 `execute` / `plan` 根据半开微秒区间计算删除求补、保留段、字幕重排与三类建议（口头禅、重复句、长停顿）；建议带可解释的 `reason`。停顿理由会区分片头与相邻两句；英文口头禅和重复句匹配忽略大小写，理由保留原词大小写。
- `duration_us` 是容器时长，不是某一路视频或音频流的时长。探测结果里的 `video_duration_us` / `audio_duration_us` 只用于展示与校验，不改变该合同。
- 提供双向时标映射（`Plan::source_to_output` / `Plan::output_to_source`），以及区间、操作、保留段和计划查询辅助方法。完整列表见 [docs/core-api.md](docs/core-api.md)。
- 最小可运行示例在 `examples/minimal`：

  ```bash
  moon run examples/minimal --target js
  moon run examples/minimal --target wasm-gc
  ```

- CI 自动化执行并断言官方最小示例在 `js` 与 `wasm-gc` 双目标下的输出与预期一致。

- Node / 浏览器宿主仍通过 `dispatch` 调用同一份核心；JS 产物只导出该入口。正在使用的编辑器不加载 WASM。
- 说明文档补了本机结构：`web/` 经 `edit-core.js` 调用这份 JS；导出和转写用阶段文案，不用百分比。
