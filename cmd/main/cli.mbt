///|
/// Result of one CLI invocation. `code` is the process exit status.
pub(all) struct CliOutcome {
  stdout : String
  stderr : String
  code : Int32
}

///|
fn cli_fail(message : String) -> CliOutcome {
  { stdout: "", stderr: "\{message}\n", code: 1, }
}

///|
fn cli_ok(stdout : String) -> CliOutcome {
  { stdout, stderr: "", code: 0, }
}

///|
fn usage_text() -> String {
  "用法：\n  check <字幕文件>\n  suggest <字幕文件>\n  cut <字幕文件> <起点秒> <终点秒> [<起点秒> <终点秒> ...]\n可选：在文件名后加 --duration-us <微秒>，按容器时长检查切点。\n"
}

///|
fn is_command(text : String) -> Bool {
  text == "check" ||
  text == "suggest" ||
  text == "cut" ||
  text == "help" ||
  text == "--help" ||
  text == "-h"
}

///|
/// Drops the runtime prefix (`node`, script path, wasm file) so the first item is the subcommand.
pub fn user_args(args : Array[String]) -> Array[String] {
  let mut index = 0
  while index < args.length() && !is_command(args[index]) {
    index += 1
  }
  let rest = []
  while index < args.length() {
    rest.push(args[index])
    index += 1
  }
  rest
}

///|
fn parse_digit_i64(text : String) -> Int64 raise {
  if text.length() == 0 {
    raise Failure("empty")
  }
  let mut value = 0L
  for c in text {
    if c < '0' || c > '9' {
      raise Failure("digit")
    }
    value = value * 10L + (c.to_int() - '0'.to_int()).to_int64()
  }
  value
}

///|
fn parse_seconds_us(text : String) -> Int64 raise {
  let parts = []
  for part in text.split(".") {
    parts.push(part.to_owned())
  }
  if parts.length() == 1 {
    return parse_digit_i64(parts[0]) * 1_000_000L
  }
  if parts.length() != 2 || parts[1].length() < 1 || parts[1].length() > 6 {
    raise Failure("seconds")
  }
  let whole = parse_digit_i64(parts[0])
  let mut frac = parse_digit_i64(parts[1])
  let mut width = parts[1].length()
  while width < 6 {
    frac = frac * 10L
    width += 1
  }
  whole * 1_000_000L + frac
}

///|
fn take_duration_flag(
  args : Array[String],
  start : Int32,
) -> (Int64?, Int32) raise {
  if start < args.length() && args[start] == "--duration-us" {
    if start + 1 >= args.length() {
      raise Failure("缺少 --duration-us 的数值")
    }
    (Some(parse_digit_i64(args[start + 1])), start + 2)
  } else {
    (None, start)
  }
}

///|
fn subtitle_duration(spans : Array[@core.Span], given : Int64?) -> Int64 {
  match given {
    Some(duration) => duration
    None => {
      let mut duration = 0L
      for span in spans {
        if span.end_us > duration {
          duration = span.end_us
        }
      }
      duration
    }
  }
}

///|
fn load_spans(
  input : String,
  duration_us : Int64?,
) -> Array[@core.Span] raise @core.Invalid {
  let limit = match duration_us {
    Some(duration) => duration
    None => 0L
  }
  @core.parse_subtitles(input, limit)
}

///|
fn format_check(spans : Array[@core.Span], duration_us : Int64) -> String {
  let overlaps = @core.overlapping_cue_count(spans)
  let out = StringBuilder()
  out.write_string("已检查 \{spans.length()} 条字幕\n")
  if overlaps > 0 {
    out.write_string(
      "其中 \{overlaps} 句时间互相重叠，请核对。\n",
    )
  }
  out.write_string("时长 \{duration_us} 微秒\n")
  out.to_string()
}

///|
fn format_suggest(spans : Array[@core.Span]) -> String {
  let suggestions = @core.suggest(spans)
  if suggestions.length() == 0 {
    return "没有建议剪点\n"
  }
  let out = StringBuilder()
  for suggestion in suggestions {
    out.write_string(
      "\{suggestion.kind} \{suggestion.span_id} \{suggestion.start_us} \{suggestion.end_us} \{suggestion.reason}\n",
    )
  }
  out.to_string()
}

///|
fn format_cut(plan : @core.Plan) -> String {
  let out = StringBuilder()
  out.write_string("保留 \{plan.kept.length()} 段\n")
  for segment in plan.kept {
    out.write_string(
      "\{segment.start_us} \{segment.end_us} \{segment.output_start_us}\n",
    )
  }
  out.write_string("成片时长 \{plan.output_duration_us} 微秒\n")
  if plan.partial_span_ids.length() > 0 {
    out.write_string(
      "\{plan.partial_span_ids.length()} 句被切点截断，已从成片字幕略去。\n",
    )
  }
  out.write_string("成片字幕\n")
  out.write_string(plan.srt)
  out.to_string()
}

///|
fn run_cut(
  input : String,
  args : Array[String],
  duration_flag : Int64?,
  cuts_from : Int32,
) -> CliOutcome {
  if args.length() - cuts_from < 2 || (args.length() - cuts_from) % 2 != 0 {
    return cli_fail("cut 需要成对的起点秒和终点秒")
  }
  try {
    let spans = load_spans(input, duration_flag)
    let duration_us = subtitle_duration(spans, duration_flag)
    let mut history = @core.History::new()
    let mut index = cuts_from
    while index < args.length() {
      let start_us = parse_seconds_us(args[index])
      let end_us = parse_seconds_us(args[index + 1])
      history = history.apply(@core.Operation::cut(start_us, end_us))
      index += 2
    }
    let result = @core.plan(duration_us, spans, history)
    cli_ok(format_cut(result.plan))
  } catch {
    @core.Invalid(message) => cli_fail(message)
    Failure(message) => cli_fail(message)
    _ => cli_fail("无法解析剪点秒数")
  }
}

///|
/// Runs check, suggest, or cut on subtitle text that has already been read.
pub fn run_cli(args : Array[String], input : String) -> CliOutcome {
  let argv = user_args(args)
  if argv.length() == 0 {
    return cli_fail(usage_text())
  }
  let command = argv[0]
  if command == "help" || command == "--help" || command == "-h" {
    return cli_ok(usage_text())
  }
  if argv.length() < 2 {
    return cli_fail(usage_text())
  }
  try {
    let (duration_flag, next) = take_duration_flag(argv, 2)
    if command == "check" {
      if next != argv.length() {
        return cli_fail(usage_text())
      }
      let spans = load_spans(input, duration_flag)
      return cli_ok(
        format_check(spans, subtitle_duration(spans, duration_flag)),
      )
    }
    if command == "suggest" {
      if next != argv.length() {
        return cli_fail(usage_text())
      }
      let spans = load_spans(input, duration_flag)
      return cli_ok(format_suggest(spans))
    }
    if command == "cut" {
      return run_cut(input, argv, duration_flag, next)
    }
    cli_fail(usage_text())
  } catch {
    @core.Invalid(message) => cli_fail(message)
    Failure(message) => cli_fail(message)
    _ => cli_fail("无法解析命令参数")
  }
}

///|
/// File path is the second user argument, after the subcommand.
pub fn cli_path(args : Array[String]) -> String? {
  let argv = user_args(args)
  if argv.length() >= 2 &&
    argv[0] != "help" &&
    argv[0] != "--help" &&
    argv[0] != "-h" {
    Some(argv[1])
  } else {
    None
  }
}
