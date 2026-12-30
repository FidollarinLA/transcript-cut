///|
fn subtitle_fail(line : Int32, message : String) -> Unit raise Invalid {
  raise Invalid("第 \{line} 行：\{message}")
}

///|
fn is_digit_char(c : Char) -> Bool {
  c >= '0' && c <= '9'
}

///|
fn is_all_digits(text : String) -> Bool {
  if text.length() == 0 {
    return false
  }
  for c in text {
    if !is_digit_char(c) {
      return false
    }
  }
  true
}

///|
fn parse_digit_value(text : String, line : Int32) -> Int64 raise Invalid {
  if !is_all_digits(text) {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  let mut value = 0L
  for c in text {
    value = value * 10L + (c.to_int() - '0'.to_int()).to_int64()
  }
  value
}

///|
fn millis_to_us(digits : String, line : Int32) -> Int64 raise Invalid {
  // 1 to 3 digits are integer milliseconds: ",40" is 40 ms, not 400 ms.
  if digits.length() < 1 || digits.length() > 3 {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  parse_digit_value(digits, line) * 1000L
}

///|
fn normalize_subtitle_text(input : String) -> String {
  let without_bom = if input.has_prefix("\uFEFF") {
    match input.strip_prefix("\uFEFF") {
      Some(rest) => rest.to_owned()
      None => input
    }
  } else {
    input
  }
  without_bom.replace_all(old="\r\n", new="\n").replace_all(old="\r", new="\n")
}

///|
fn split_subtitle_lines(input : String) -> Array[String] {
  let lines = []
  for part in input.split("\n") {
    lines.push(part.to_owned())
  }
  // A trailing newline produces a final empty piece that is not a real line.
  if lines.length() > 0 && lines[lines.length() - 1] == "" {
    let _ = lines.pop()
  }
  lines
}

///|
fn line_text(lines : Array[String], index : Int32) -> String {
  if index < 0 || index >= lines.length() {
    ""
  } else {
    lines[index]
  }
}

///|
fn skip_blank_lines(lines : Array[String], start : Int32) -> Int32 {
  let mut index = start
  while index < lines.length() && lines[index].trim().to_owned() == "" {
    index += 1
  }
  index
}

///|
fn looks_like_webvtt(lines : Array[String]) -> Bool {
  let mut index = 0
  while index < lines.length() {
    let text = lines[index].trim().to_owned()
    if text != "" {
      return text == "WEBVTT" ||
        text.has_prefix("WEBVTT ") ||
        text.has_prefix("WEBVTT\t")
    }
    index += 1
  }
  false
}

///|
fn parse_clock(
  text : String,
  line : Int32,
  require_hours : Bool,
) -> Int64 raise Invalid {
  let trimmed = text.trim().to_owned()
  let parts = []
  for part in trimmed.split(":") {
    parts.push(part.to_owned())
  }
  let (hours, minutes, rest) = if parts.length() == 3 {
    (parts[0], parts[1], parts[2])
  } else if parts.length() == 2 && !require_hours {
    ("0", parts[0], parts[1])
  } else {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
    ("", "", "")
  }
  if hours.length() < 2 && require_hours {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  if minutes.length() != 2 {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  let second_parts = []
  for part in rest.split(",") {
    second_parts.push(part.to_owned())
  }
  let (seconds, millis) = if second_parts.length() == 2 {
    (second_parts[0], second_parts[1])
  } else {
    let dotted = []
    for part in rest.split(".") {
      dotted.push(part.to_owned())
    }
    if dotted.length() == 2 {
      (dotted[0], dotted[1])
    } else {
      subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
      ("", "")
    }
  }
  if seconds.length() != 2 {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  let hour_value = parse_digit_value(hours, line)
  let minute_value = parse_digit_value(minutes, line)
  let second_value = parse_digit_value(seconds, line)
  if minute_value > 59L || second_value > 59L {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  let millis_us = millis_to_us(millis, line)
  ((hour_value * 60L + minute_value) * 60L + second_value) * 1_000_000L +
  millis_us
}

///|
fn parse_timing_line(
  text : String,
  line : Int32,
  require_hours : Bool,
) -> (Int64, Int64) raise Invalid {
  let trimmed = text.trim().to_owned()
  match trimmed.split_once("-->") {
    Some((left, right)) => {
      let start_us = parse_clock(left.to_owned(), line, require_hours)
      let right_text = right.trim().to_owned()
      // Cue settings after the end timestamp are ignored.
      let end_token = match right_text.split_once(" ") {
        Some((token, _)) => token.to_owned()
        None =>
          match right_text.split_once("\t") {
            Some((token, _)) => token.to_owned()
            None => right_text
          }
      }
      let end_us = parse_clock(end_token, line, require_hours)
      (start_us, end_us)
    }
    None => {
      subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
      (0L, 0L)
    }
  }
}

///|
fn collect_cue_text(
  lines : Array[String],
  start : Int32,
) -> (String, Int32, Int32) {
  let pieces = []
  let mut index = start
  let mut last_line = start
  while index < lines.length() && lines[index].trim().to_owned() != "" {
    pieces.push(lines[index].trim().to_owned())
    last_line = index + 1
    index += 1
  }
  let text = pieces.join(" ").trim().to_owned()
  (text, index, last_line)
}

///|
fn push_cue(
  spans : Array[Span],
  start_us : Int64,
  end_us : Int64,
  text : String,
  line : Int32,
  duration_us : Int64,
) -> Unit raise Invalid {
  if text == "" {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  if end_us <= start_us {
    subtitle_fail(line, "SRT 包含无效时间码或空白字幕")
  }
  if duration_us > 0L {
    if start_us >= duration_us || end_us > duration_us + 100_000L {
      subtitle_fail(
        line, "字幕时间超出视频范围，请检查字幕和视频是否匹配",
      )
    }
  }
  let clamped_end = if duration_us > 0L && end_us > duration_us {
    duration_us
  } else {
    end_us
  }
  if clamped_end <= start_us {
    subtitle_fail(
      line, "字幕时间超出视频范围，请检查字幕和视频是否匹配",
    )
  }
  spans.push({
    id: "span-\{spans.length() + 1}",
    start_us,
    end_us: clamped_end,
    text,
  })
}

///|
fn parse_srt_lines(
  lines : Array[String],
  duration_us : Int64,
) -> Array[Span] raise Invalid {
  let spans : Array[Span] = []
  let mut index = skip_blank_lines(lines, 0)
  if index >= lines.length() {
    raise Invalid("这份字幕是空的。请换一份带时间的 SRT。")
  }
  while index < lines.length() {
    index = skip_blank_lines(lines, index)
    if index >= lines.length() {
      break
    }
    let cue_line = index + 1
    let first = lines[index].trim().to_owned()
    if is_all_digits(first) {
      index += 1
      if index >= lines.length() || lines[index].trim().to_owned() == "" {
        subtitle_fail(cue_line, "SRT 包含无效时间码或空白字幕")
      }
    }
    let timing_line = index + 1
    let (start_us, end_us) = parse_timing_line(
      line_text(lines, index),
      timing_line,
      true,
    )
    index += 1
    if index >= lines.length() || lines[index].trim().to_owned() == "" {
      subtitle_fail(timing_line, "SRT 包含无效时间码或空白字幕")
    }
    let (text, next, text_line) = collect_cue_text(lines, index)
    push_cue(spans, start_us, end_us, text, text_line, duration_us)
    if spans.length() > 5000 {
      raise Invalid("字幕片段超过 5000 条")
    }
    index = next
  }
  if spans.length() == 0 {
    raise Invalid("这份字幕是空的。请换一份带时间的 SRT。")
  }
  spans
}

///|
fn is_vtt_metadata_block(text : String) -> Bool {
  text == "NOTE" ||
  text.has_prefix("NOTE ") ||
  text.has_prefix("NOTE\t") ||
  text == "STYLE" ||
  text.has_prefix("STYLE ") ||
  text == "REGION" ||
  text.has_prefix("REGION ")
}

///|
fn parse_vtt_lines(
  lines : Array[String],
  duration_us : Int64,
) -> Array[Span] raise Invalid {
  let spans : Array[Span] = []
  let mut index = 0
  // Skip the WEBVTT header and any header metadata until the first blank line.
  while index < lines.length() && lines[index].trim().to_owned() != "" {
    index += 1
  }
  while index < lines.length() {
    index = skip_blank_lines(lines, index)
    if index >= lines.length() {
      break
    }
    let block_line = index + 1
    let first = lines[index].trim().to_owned()
    if is_vtt_metadata_block(first) {
      index += 1
      while index < lines.length() && lines[index].trim().to_owned() != "" {
        index += 1
      }
      continue
    }
    if !first.contains("-->") {
      index += 1
      if index >= lines.length() {
        subtitle_fail(block_line, "SRT 包含无效时间码或空白字幕")
      }
    }
    let timing_line = index + 1
    let (start_us, end_us) = parse_timing_line(
      line_text(lines, index),
      timing_line,
      false,
    )
    index += 1
    if index >= lines.length() || lines[index].trim().to_owned() == "" {
      subtitle_fail(timing_line, "SRT 包含无效时间码或空白字幕")
    }
    let (text, next, text_line) = collect_cue_text(lines, index)
    push_cue(spans, start_us, end_us, text, text_line, duration_us)
    if spans.length() > 5000 {
      raise Invalid("字幕片段超过 5000 条")
    }
    index = next
  }
  if spans.length() == 0 {
    raise Invalid("这份字幕是空的。请换一份带时间的 SRT。")
  }
  spans
}

///|
fn sort_spans(spans : Array[Span]) -> Array[Span] {
  spans.sort_by((a, b) => a.start_us.compare(b.start_us))
  spans
}

///|
/// Parses SRT or WebVTT into transcript spans.
/// `duration_us <= 0` skips the media-range check so a file can be validated on its own.
/// Errors name the 1-based line of the first problem.
pub fn parse_subtitles(
  input : String,
  duration_us : Int64,
) -> Array[Span] raise Invalid {
  let lines = split_subtitle_lines(normalize_subtitle_text(input))
  let spans = if looks_like_webvtt(lines) {
    parse_vtt_lines(lines, duration_us)
  } else {
    parse_srt_lines(lines, duration_us)
  }
  sort_spans(spans)
}

///|
/// Counts cues that share any time with another cue. Touching endpoints do not overlap.
pub fn overlapping_cue_count(spans : Array[Span]) -> Int32 {
  let ordered = spans.copy()
  ordered.sort_by((a, b) => {
    let by_start = a.start_us.compare(b.start_us)
    if by_start != 0 {
      by_start
    } else {
      a.end_us.compare(b.end_us)
    }
  })
  let hit : Map[Int32, Bool] = Map([])
  let mut i = 0
  while i < ordered.length() {
    let mut j = i + 1
    while j < ordered.length() {
      if ordered[j].start_us >= ordered[i].end_us {
        break
      }
      hit[i] = true
      hit[j] = true
      j += 1
    }
    i += 1
  }
  hit.length()
}

///|
fn vtt_time(ms : Int64) -> String {
  let hours = padded(ms / 3600000L, 2)
  let minutes = padded(ms / 60000L % 60L, 2)
  let seconds = padded(ms / 1000L % 60L, 2)
  let millis = padded(ms % 1000L, 3)
  "\{hours}:\{minutes}:\{seconds}.\{millis}"
}

///|
/// Serializes remapped captions into WebVTT. Cue settings and styles are omitted.
pub fn serialize_vtt(captions : Array[Span]) -> String {
  let out = StringBuilder()
  out.write_string("WEBVTT\n\n")
  let mut index = 1
  for caption in captions {
    let start = (caption.start_us + 999L) / 1000L
    let end = caption.end_us / 1000L
    if end > start {
      let line = caption.text
        .replace_all(old="\r", new=" ")
        .replace_all(old="\n", new=" ")
      out.write_string(
        "\{index}\n\{vtt_time(start)} --> \{vtt_time(end)}\n\{line}\n\n",
      )
      index += 1
    }
  }
  out.to_string()
}

///|
fn spans_to_json(spans : Array[Span]) -> Json {
  let items = []
  for span in spans {
    items.push(
      Json::object({
        "id": Json::string(span.id),
        "start_us": Json::string(span.start_us.to_string()),
        "end_us": Json::string(span.end_us.to_string()),
        "text": Json::string(span.text),
      }),
    )
  }
  Json::array(items)
}

///|
/// JSON entry for JS hosts. Duration and span times are decimal Int64 strings.
#export_name("parse_subtitles")
pub fn parse_subtitles_json(input : String, duration_us : String) -> String {
  try {
    let duration = parse_digit_value(duration_us, 1)
    let spans = parse_subtitles(input, duration)
    Json::object({ "spans": spans_to_json(spans) }).stringify()
  } catch {
    Invalid(message) =>
      Json::object({ "error": Json::string(message) }).stringify()
  }
}
