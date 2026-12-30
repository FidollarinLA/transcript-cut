# MoonBit 核心库 API

`core/` 是可被其他 MoonBit 项目复用的剪辑核心，已用 `--target js` 和 `--target wasm-gc` 检查并测试。编辑器加载的是构建出的 JS `dispatch`，不是浏览器里的另一套 WASM 运行时。

仓库包名是 `FidollarinLA/transcript_cut`。这个仓库还没有执行 `moon publish`，不要把该名称写成已经发布。

## 计划构建与执行

- `execute(request : Request) -> EditResult raise Invalid`：根据半开微秒区间计算删除求补集、有序保留区间、字幕重算与建议候选。
- `plan(duration_us : Int64, spans : Array[Span], history : History) -> EditResult raise Invalid`：只读计算剪辑计划，不推进编辑历史。
- `dispatch(input : String) -> String`：面向 JS / Node 宿主的 JSON 字符串入口。边界上 Int64 时标用十进制字符串，内部完成 JSON 解析、执行与序列化往返。
- `parse_subtitles(input : String, duration_us : Int64) -> Array[Span] raise Invalid`：读取 SRT 或 WebVTT。`duration_us <= 0` 时不做视频时长检查。报错写明第几行。空文件提示「这份字幕是空的」。
- `parse_subtitles_json(input : String, duration_us : String) -> String`：给 JS 宿主的字幕入口，时标用十进制字符串。
- `serialize_vtt(captions)`：把字幕数组格式化成 WebVTT。
- `overlapping_cue_count(spans)`：统计与另一句时间重叠的句数。端点相接不算重叠。

## 双向时间轴映射

- `Plan::source_to_output(self : Plan, source_us : Int64) -> Int64?`：把源视频微秒时间戳映射到输出时间轴。被删片段和界外返回 `None`。
- `Plan::output_to_source(self : Plan, output_us : Int64) -> Int64?`：把成片时间戳映射回原始素材。跨界和界外返回 `None`。

## 计划与区间状态

- `Plan::is_empty(self : Plan) -> Bool`：剪辑后是否已无保留内容。
- `Plan::is_deleted(self : Plan, source_us : Int64) -> Bool`：源微秒点是否落入删除区间。
- `Plan::is_covered(self : Plan, start_us : Int64, end_us : Int64) -> Bool`：半开区间是否完全被剪除。
- `Plan::is_partial(self : Plan, span_id : String) -> Bool`：某句字幕是否被部分切断、需要复核。
- `Plan::is_span_covered(self : Plan, span : Span) -> Bool` / `Plan::is_suggestion_covered(self : Plan, suggestion : Suggestion) -> Bool`：整句或建议区间是否已完全落入删除区。
- `Plan::find_kept_segment(self : Plan, source_us : Int64) -> Segment?` / `Plan::find_kept_segment_at_output(self : Plan, output_us : Int64) -> Segment?`：按源时标或成片时标查找保留段。
- `Plan::find_cut(self : Plan, source_us : Int64) -> Interval?`：按源时标查找覆盖该点的删除区间。
- `Plan::find_caption(self : Plan, span_id : String) -> Span?` / `Plan::find_caption_at(self : Plan, output_us : Int64) -> Span?`：在重排后的字幕里按 ID 或成片时标查找。
- `Plan::total_deleted_us(self : Plan) -> Int64`：所有删除区间的累计微秒时长。
- `Plan::validate_output(self : Plan, min_segment_duration_us : Int64, max_segments : Int32) -> Unit raise Invalid`：校验导出计划非空、不超过最大段数，且段长不低于帧间隔。
- `Plan::validate_video_frames(self : Plan, frame_times : Array[Int64], video_end_us : Int64) -> Unit raise Invalid` 与顶层 `validate_video_frames(segments, frame_times, video_end_us)`：校验每个保留段在画面仍显示期间有帧，含变帧率停帧。
- `validate_export_output(kept, fps)`：校验保留段非空、不超过 100 段，且每段不短于平均一帧。
- `is_variable_frame_rate(frame_times)`：帧间隔相对中位数偏差超过 2 ms 时视为变帧率。
- `export_filter_complex(kept, video_index, audio_index, output_duration_us, frame_times)`：生成导出用的 FFmpeg `-filter_complex` 文本。`dispatch` 的 `export_plan` 同时返回滤镜文本和对应的 `-fps_mode` 参数。
- `find_span_at(spans, source_us)` / `find_span_by_id(spans, id)`：在源字幕里按时标或 ID 查找句段。

## 区间、操作、分段与历史

- `merge_intervals(cuts : Array[Interval]) -> Array[Interval]`：把重叠、相邻、无序的半开区间合并成有序不相交区间。
- `Interval::contains` / `covers` / `overlaps` / `duration` / `intersection` / `adjacent` / `touching_or_overlapping` / `union`：半开微秒区间运算。不相交且不相邻时，`intersection` / `union` 返回 `None`。
- `Span::to_interval(self : Span) -> Interval`：取句段的半开时标区间。
- `Operation::cut(start_us, end_us)` / `Operation::correct(span_id, text)`：构造剪除或修字操作。`duration()`、`to_interval()`、`is_cut()`、`is_correct()` 用来检查操作。
- `Segment::duration` / `contains` / `output_end_us` / `to_interval` / `to_output_interval` / `output_contains` / `source_to_output` / `output_to_source` / `has_frame`：保留段在源时间轴和成片时间轴上的映射，以及帧是否存在。
- `History::new()` / `undo()` / `redo()` / `apply(op)` / `can_undo()` / `can_redo()`：不可变操作历史。

## 字幕重排与建议

- `remap_captions(spans, kept, corrections)`：把字幕映射到保留段，标记跨切点的需复核句，应用修改文字并剔除空字幕。
- `serialize_srt(captions)`：把字幕数组格式化成 SRT。
- `suggest(spans)`：探测口头禅（中英文语气助词，英文忽略大小写）、重复句（标点和字母大小写归一化后比对）和静音长停顿（至少 1.8 秒）。`reason` 会写明原因；停顿会区分片头和相邻两句。默认在停顿两侧各留 0.25 秒。
- `suggest_with_rules(spans, rules)`：用可调的停顿阈值、留白和口头禅词表生成同样三类建议。空词表不再标口头禅。留白吃掉整段停顿时不列出该停顿。建议只定位，不改剪辑计划。
- `Operation::cut_many(cuts)`：把多段剪除收成一步历史，一次撤销即可全部恢复。
- `Suggestion` 包含 `kind`、`span_id`、`start_us`、`end_us` 和 `reason`，并有 `duration()`、`contains(ts)`、`to_interval()` 和 `explain()`。

## JSON

`Request`、`History`、`Span`、`Suggestion`、`Operation` 支持 `from_json` / `to_json`。`EditResult`、`Plan`、`Interval`、`Segment` 支持 `to_json`。导出的结构体使用 `pub(all)`。

## 最小示例

`examples/minimal` 在 6 秒容器上剪掉 `[1s, 3s)`，并打印保留段数量、成片时长，以及源时标 `4000000us` 映射后的成片时标。

```bash
moon run examples/minimal --target js
moon run examples/minimal --target wasm-gc
```

两行预期输出：

```text
kept 2 segments, output_duration_us=4000000
source 4000000us -> output 2000000us
```
