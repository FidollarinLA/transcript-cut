///|
fn parse_ok(input : String, duration_us : Int64) -> Array[@core.Span] raise {
  @core.parse_subtitles(input, duration_us)
}

///|
fn expect_error(
  input : String,
  duration_us : Int64,
  fragment : String,
) -> Unit raise {
  let mut caught = false
  try {
    let _ = @core.parse_subtitles(input, duration_us)
  } catch {
    @core.Invalid(msg) => {
      caught = true
      assert_true(msg.contains(fragment))
    }
  }
  assert_true(caught)
}

///|
test "parse SRT with BOM, CRLF, and clamp to duration" {
  let spans = parse_ok(
    "\uFEFF1\r\n00:00:00,100 --> 00:00:01,040\r\n你好\r\n", 1_000_000L,
  )
  assert_eq(spans.length(), 1)
  assert_eq(spans[0].id, "span-1")
  assert_eq(spans[0].start_us, 100_000L)
  assert_eq(spans[0].end_us, 1_000_000L)
  assert_eq(spans[0].text, "你好")
}

///|
test "parse SRT rejects a bad timestamp and names the line" {
  expect_error(
    "1\n00:00:91,100 --> 00:00:01,040\n你好", 1_000_000L, "第 2 行",
  )
}

///|
test "parse SRT accepts extra blank lines between cues" {
  let extra = "1\n00:00:00,000 --> 00:00:01,000\n甲\n\n\n2\n00:00:01,000 --> 00:00:02,000\n乙\n\n"
  let spans = parse_ok(extra, 2_000_000L)
  assert_eq(spans.length(), 2)
  assert_eq(spans[0].text, "甲")
  assert_eq(spans[1].text, "乙")
  let crlf = parse_ok(
    "1\r\n00:00:00,000 --> 00:00:01,000\r\n甲\r\n\r\n\r\n2\r\n00:00:01,000 --> 00:00:02,000\r\n乙\r\n",
    2_000_000L,
  )
  assert_eq(crlf.length(), 2)
}

///|
test "parse SRT still rejects a blank cue and an empty file" {
  expect_error(
    "1\n00:00:00,000 --> 00:00:01,000\n\n\n2\n00:00:01,000 --> 00:00:02,000\n乙",
    2_000_000L, "空白字幕",
  )
  expect_error("\n\n", 2_000_000L, "这份字幕是空的")
}

///|
test "overlapping cues still parse and are counted" {
  let spans = parse_ok(
    "1\n00:00:00,000 --> 00:00:02,000\n甲\n\n2\n00:00:01,500 --> 00:00:03,000\n乙\n\n3\n00:00:03,000 --> 00:00:04,000\n丙\n",
    4_000_000L,
  )
  assert_eq(spans.length(), 3)
  assert_eq(@core.overlapping_cue_count(spans), 2)
  let touching = parse_ok(
    "1\n00:00:00,000 --> 00:00:01,000\n甲\n\n2\n00:00:01,000 --> 00:00:02,000\n乙\n",
    2_000_000L,
  )
  assert_eq(@core.overlapping_cue_count(touching), 0)
}

///|
test "parse SRT reads 1 to 3 millisecond digits as integer milliseconds" {
  let short = parse_ok(
    "1\n00:00:00,0 --> 00:00:01,40\n短毫秒\n\n2\n00:00:01,40 --> 00:00:02,080\n两位和三位\n",
    3_000_000L,
  )
  assert_eq(short[0].start_us, 0L)
  assert_eq(short[0].end_us, 1_040_000L)
  assert_eq(short[1].start_us, 1_040_000L)
  assert_eq(short[1].end_us, 2_080_000L)
  let dotted = parse_ok(
    "1\n00:00:00.5 --> 00:00:01.08\n句点分隔\n", 2_000_000L,
  )
  assert_eq(dotted[0].start_us, 5_000L)
  assert_eq(dotted[0].end_us, 1_008_000L)
  let three = parse_ok(
    "1\n00:00:00,100 --> 00:00:01,040\n三位毫秒\n", 2_000_000L,
  )
  assert_eq(three[0].start_us, 100_000L)
  assert_eq(three[0].end_us, 1_040_000L)
}

///|
test "parse SRT rejects four-digit, missing, and empty milliseconds" {
  expect_error(
    "1\n00:00:00,0000 --> 00:00:01,000\n四位毫秒\n", 2_000_000L, "第 2 行",
  )
  expect_error(
    "1\n00:00:00 --> 00:00:01,000\n缺毫秒\n", 2_000_000L, "第 2 行",
  )
  expect_error(
    "1\n00:00:00, --> 00:00:01,000\n空毫秒\n", 2_000_000L, "第 2 行",
  )
}

///|
test "parse WebVTT with optional hours, NOTE, and cue settings" {
  let input =
    #|WEBVTT
    #|
    #|NOTE this is ignored
    #|still ignored
    #|
    #|intro
    #|00:00.000 --> 00:02.000 align:start
    #|开场
    #|
    #|00:00:02.000 --> 00:00:04.000
    #|第二句
    #|还有一行
    #|
  let spans = parse_ok(input, 12_000_000L)
  assert_eq(spans.length(), 2)
  assert_eq(spans[0].text, "开场")
  assert_eq(spans[0].start_us, 0L)
  assert_eq(spans[0].end_us, 2_000_000L)
  assert_eq(spans[1].text, "第二句 还有一行")
  assert_eq(spans[1].start_us, 2_000_000L)
}

///|
test "serialize VTT and SRT keep remapped cue times" {
  let captions : Array[@core.Span] = [
    { id: "keep", start_us: 2_000_000L, end_us: 4_000_000L, text: "更正", },
  ]
  assert_eq(
    @core.serialize_srt(captions),
    "1\n00:00:02,000 --> 00:00:04,000\n更正\n\n",
  )
  assert_eq(
    @core.serialize_vtt(captions),
    "WEBVTT\n\n1\n00:00:02.000 --> 00:00:04.000\n更正\n\n",
  )
}

///|
test "parse_subtitles_json reports the error line" {
  let raw = @core.parse_subtitles_json(
    "1\n00:00:00,000 --> 00:00:01,000\n好\n\n2\nbad --> time\n坏\n", "2000000",
  )
  assert_true(raw.contains("第 6 行"))
}

///|
test "unbounded parse skips the media duration check" {
  let spans = parse_ok("1\n00:00:10,000 --> 00:00:12,000\n后面\n", 0L)
  assert_eq(spans[0].start_us, 10_000_000L)
  assert_eq(spans[0].end_us, 12_000_000L)
}
