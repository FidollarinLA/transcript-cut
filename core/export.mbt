///|
let export_second_us : Int64 = 1_000_000L

///|
let export_max_segments : Int32 = 100

///|
/// Formats integer microseconds as seconds with six decimal places.
/// Matches JavaScript `(us / 1_000_000).toFixed(6)` for the supported range.
fn format_seconds(us : Int64) -> String {
  let negative = us < 0L
  let abs = if negative { -us } else { us }
  let whole = abs / export_second_us
  let frac = abs % export_second_us
  let body = "\{whole}.\{frac.to_string().pad_start(6, '0')}"
  if negative {
    "-\{body}"
  } else {
    body
  }
}

///|
fn escape_commas(expression : String) -> String {
  expression.replace_all(old=",", new="\\,")
}

///|
fn join_strings(parts : Array[String], separator : String) -> String {
  let buf = StringBuilder()
  for i, part in parts {
    if i > 0 {
      buf.write_string(separator)
    }
    buf.write_string(part)
  }
  buf.to_string()
}

///|
/// True when a source frame is still on screen during `[start_us, end_us)`.
/// A VFR hold keeps the previous timestamp visible until the next frame, or
/// until `video_end_us` after the last frame.
pub fn Segment::covers_display(
  self : Segment,
  frame_times : Array[Int64],
  video_end_us : Int64,
) -> Bool {
  for i, pts in frame_times {
    let display_end = if i + 1 < frame_times.length() {
      frame_times[i + 1]
    } else {
      video_end_us
    }
    if pts < self.end_us && display_end > self.start_us {
      return true
    }
  }
  false
}

///|
/// Validates export constraints: at least one kept segment, at most 100
/// segments, and every segment at least one average frame long.
pub fn validate_export_output(
  kept : Array[Segment],
  fps : Double,
) -> Unit raise Invalid {
  if kept.length() == 0 {
    raise Invalid("成片没有保留片段")
  }
  if kept.length() > export_max_segments {
    raise Invalid("当前版本最多导出 100 个保留片段")
  }
  let frame_us = (export_second_us.to_double() / fps).floor().to_int64()
  for segment in kept {
    if segment.end_us - segment.start_us < frame_us {
      raise Invalid(
        "有保留片段短于平均一帧，请调整切点后导出",
      )
    }
  }
}

///|
/// Validates that every retained segment still has a picture on screen.
/// A hold that started before the in-point counts; a range after the video
/// track ends does not.
pub fn validate_video_frames(
  segments : Array[Segment],
  frame_times : Array[Int64],
  video_end_us : Int64,
) -> Unit raise Invalid {
  for i, segment in segments {
    if !segment.covers_display(frame_times, video_end_us) {
      raise Invalid(
        "第 \{i + 1} 个保留片段没有视频帧，请扩大区间或调整切点",
      )
    }
  }
}

///|
fn segment_lead_pts(
  frame_times : Array[Int64],
  start_us : Int64,
  end_us : Int64,
) -> Int64? {
  let mut lead : Int64? = None
  for pts in frame_times {
    if pts <= start_us {
      lead = Some(pts)
    } else {
      match lead {
        None if pts < end_us => return Some(pts)
        _ => break
      }
    }
  }
  lead
}

///|
fn last_mapped_pts(
  segments : Array[Segment],
  frame_times : Array[Int64],
) -> Int64 {
  let segment = segments[segments.length() - 1]
  let mut last = segment_lead_pts(frame_times, segment.start_us, segment.end_us)
  for pts in frame_times {
    if pts >= segment.start_us && pts < segment.end_us {
      last = Some(pts)
    }
  }
  match last {
    None => 0L
    Some(pts) if pts < segment.start_us => segment.output_start_us
    Some(pts) => pts - segment.start_us + segment.output_start_us
  }
}

///|
fn shifted_pts(segment : Segment) -> String {
  "if(lt(PTS,\{segment.start_us}),\{segment.output_start_us},PTS-(\{segment.start_us}-\{segment.output_start_us}))"
}

///|
/// True when at least one frame gap differs from the median by more than 2 ms.
/// Constant-rate files can jitter by about a millisecond after timestamp rounding.
pub fn is_variable_frame_rate(frame_times : Array[Int64]) -> Bool {
  if frame_times.length() < 3 {
    return false
  }
  let gaps : Array[Int64] = []
  for i = 1; i < frame_times.length(); i = i + 1 {
    gaps.push(frame_times[i] - frame_times[i - 1])
  }
  let sorted = gaps.copy()
  sorted.sort()
  let median = sorted[sorted.length() / 2]
  for gap in gaps {
    let diff = if gap > median { gap - median } else { median - gap }
    if diff > 2_000L {
      return true
    }
  }
  false
}

///|
fn video_filter(
  segments : Array[Segment],
  index : Int32,
  duration_us : Int64,
  frame_times : Array[Int64],
  variable : Bool,
) -> String raise Invalid {
  if segments.length() == 0 {
    raise Invalid("成片没有保留片段")
  }
  let keep_parts : Array[String] = []
  for segment in segments {
    let lead = match
      segment_lead_pts(frame_times, segment.start_us, segment.end_us) {
      Some(pts) => pts
      None => segment.start_us
    }
    let threshold = if lead - 1L > 0L { lead - 1L } else { 0L }
    keep_parts.push("gte(pts,\{threshold})*lt(pts,\{segment.end_us})")
  }
  let keep = join_strings(keep_parts, "+")
  let mut mapped = shifted_pts(segments[segments.length() - 1])
  let mut i = segments.length() - 2
  while i >= 0 {
    let segment = segments[i]
    mapped = "if(lt(PTS,\{segment.end_us}),\{shifted_pts(segment)},\{mapped})"
    i -= 1
  }
  let length = format_seconds(duration_us)
  if !variable {
    return "[0:\{index}]settb=AVTB,select=\{escape_commas(keep)},tpad=stop_mode=clone:stop=-1,setpts=\{escape_commas(mapped)},trim=duration=\{length}[outv]"
  }
  let missing_raw = duration_us - last_mapped_pts(segments, frame_times)
  let missing = if missing_raw > 0L { missing_raw } else { 0L }
  let tail = if missing > 0L {
    ",tpad=stop_mode=clone:stop_duration=\{format_seconds(missing)}"
  } else {
    ""
  }
  "[0:\{index}]settb=AVTB,select=\{escape_commas(keep)},setpts=\{escape_commas(mapped)},fps=60\{tail},trim=duration=\{length}[outv]"
}

///|
fn audio_filters(
  segments : Array[Segment],
  index : Int32,
  duration_us : Int64,
) -> Array[String] raise Invalid {
  if segments.length() == 0 {
    raise Invalid("成片没有保留片段")
  }
  let length = format_seconds(duration_us)
  let finish = "apad=whole_dur=\{length},atrim=duration=\{length}[outa]"
  let count = segments.length()
  let filters : Array[String] = []
  if count > 1 {
    let branches = StringBuilder()
    for i = 0; i < count; i = i + 1 {
      branches.write_string("[a\{i}]")
    }
    filters.push("[0:\{index}]asplit=\{count}\{branches.to_string()}")
  }
  for i, segment in segments {
    let trim = "start=\{format_seconds(segment.start_us)}:end=\{format_seconds(segment.end_us)}"
    let input = if count > 1 { "[a\{i}]" } else { "[0:\{index}]" }
    let output = if count > 1 { "[ca\{i}]" } else { ",\{finish}" }
    filters.push("\{input}atrim=\{trim},asetpts=PTS-STARTPTS\{output}")
  }
  if count > 1 {
    let clips = StringBuilder()
    for i = 0; i < count; i = i + 1 {
      clips.write_string("[ca\{i}]")
    }
    filters.push("\{clips.to_string()}concat=n=\{count}:v=0:a=1,\{finish}")
  }
  filters
}

///|
/// Builds the FFmpeg `-filter_complex` text for one export.
/// JavaScript passes this string to FFmpeg unchanged.
pub fn export_filter_complex(
  kept : Array[Segment],
  video_index : Int32,
  audio_index : Int32,
  output_duration_us : Int64,
  frame_times : Array[Int64],
) -> String raise Invalid {
  let parts = [
    video_filter(
      kept,
      video_index,
      output_duration_us,
      frame_times,
      is_variable_frame_rate(frame_times),
    ),
  ]
  for filter in audio_filters(kept, audio_index, output_duration_us) {
    parts.push(filter)
  }
  join_strings(parts, ";")
}

///|
fn json_field(json : Json, key : String) -> Json raise Invalid {
  match json {
    Object(fields) =>
      match fields.get(key) {
        Some(value) => value
        None => raise Invalid("无法解析编辑请求")
      }
    _ => raise Invalid("无法解析编辑请求")
  }
}

///|
fn json_action(json : Json) -> String? {
  match json {
    Object(fields) =>
      match fields.get("action") {
        Some(String(action)) => Some(action)
        _ => None
      }
    _ => None
  }
}

///|
fn decode_kept(json : Json) -> Array[Segment] raise {
  @json.from_json(json_field(json, "kept"))
}

///|
fn decode_frame_times(json : Json) -> Array[Int64] raise {
  @json.from_json(json_field(json, "frame_times"))
}

///|
/// Handles export-plan JSON actions. Returns `None` when `action` is an edit
/// request so `dispatch` can keep the original path.
fn try_export_dispatch(json : Json) -> String? raise {
  match json_action(json) {
    Some("validate_output") => {
      let kept : Array[Segment] = decode_kept(json)
      let fps : Double = @json.from_json(json_field(json, "fps"))
      validate_export_output(kept, fps)
      Some(Json::object({ "ok": Json::boolean(true) }).stringify())
    }
    Some("validate_video_frames") => {
      let kept : Array[Segment] = decode_kept(json)
      let frame_times = decode_frame_times(json)
      let video_end_us : Int64 = @json.from_json(
        json_field(json, "video_end_us"),
      )
      validate_video_frames(kept, frame_times, video_end_us)
      Some(Json::object({ "ok": Json::boolean(true) }).stringify())
    }
    Some("export_plan") => {
      let kept : Array[Segment] = decode_kept(json)
      let video_index : Int32 = @json.from_json(json_field(json, "video_index"))
      let audio_index : Int32 = @json.from_json(json_field(json, "audio_index"))
      let output_duration_us : Int64 = @json.from_json(
        json_field(json, "output_duration_us"),
      )
      let frame_times = decode_frame_times(json)
      let variable = is_variable_frame_rate(frame_times)
      let filter_complex = export_filter_complex(
        kept, video_index, audio_index, output_duration_us, frame_times,
      )
      let ffmpeg_args = if variable {
        Json::array([Json::string("-fps_mode"), Json::string("cfr")])
      } else {
        Json::array([
          Json::string("-enc_time_base:v"),
          Json::string("1:1000000"),
          Json::string("-fps_mode"),
          Json::string("vfr"),
        ])
      }
      Some(
        Json::object({
          "filter_complex": Json::string(filter_complex),
          "ffmpeg_args": ffmpeg_args,
        }).stringify(),
      )
    }
    Some("is_variable_frame_rate") => {
      let frame_times = decode_frame_times(json)
      Some(
        Json::object({
          "variable": Json::boolean(is_variable_frame_rate(frame_times)),
        }).stringify(),
      )
    }
    _ => None
  }
}
