///|
fn demo_srt() -> String {
  "1\n00:00:00,000 --> 00:00:02,000\n今天我们来演示如何用文字剪视频。\n\n2\n00:00:02,000 --> 00:00:04,000\n呃。\n\n3\n00:00:05,000 --> 00:00:06,000\n打开样例，点击这一行定位。\n\n4\n00:00:06,500 --> 00:00:07,500\n打开样例，点击这一行定位。\n\n5\n00:00:10,000 --> 00:00:12,000\n剪好后，导出成片和字幕。\n"
}

///|
test "user_args skips the js runtime prefix" {
  let args = user_args(["node", "main.js", "check", "demo.srt"])
  assert_eq(args.length(), 2)
  assert_eq(args[0], "check")
  assert_eq(args[1], "demo.srt")
}

///|
test "check reports cue count and duration" {
  let outcome = run_cli(["check", "demo.srt"], demo_srt())
  assert_eq(outcome.code, 0)
  assert_eq(outcome.stdout, "已检查 5 条字幕\n时长 12000000 微秒\n")
}

///|
test "check names the overlapping cue count" {
  let input = "1\n00:00:00,000 --> 00:00:02,000\n甲\n\n2\n00:00:01,500 --> 00:00:03,000\n乙\n"
  let outcome = run_cli(["check", "overlap.srt"], input)
  assert_eq(outcome.code, 0)
  assert_true(
    outcome.stdout.contains("其中 2 句时间互相重叠，请核对。"),
  )
}

///|
test "suggest lists filler, repeat, and pause from the demo captions" {
  let outcome = run_cli(["suggest", "demo.srt"], demo_srt())
  assert_eq(outcome.code, 0)
  assert_true(outcome.stdout.contains("filler span-2"))
  assert_true(outcome.stdout.contains("口头禅「呃」"))
  assert_true(outcome.stdout.contains("repeat span-4"))
  assert_true(outcome.stdout.contains("pause span-5"))
}

///|
test "cut reprints remapped SRT for the demo filler" {
  let outcome = run_cli(["cut", "demo.srt", "2", "4"], demo_srt())
  assert_eq(outcome.code, 0)
  assert_true(outcome.stdout.contains("保留 2 段\n"))
  assert_true(outcome.stdout.contains("成片时长 10000000 微秒\n"))
  assert_true(
    outcome.stdout.contains(
      "1\n00:00:00,000 --> 00:00:02,000\n今天我们来演示如何用文字剪视频。\n\n",
    ),
  )
  assert_true(
    outcome.stdout.contains(
      "2\n00:00:03,000 --> 00:00:04,000\n打开样例，点击这一行定位。\n\n",
    ),
  )
  assert_false(outcome.stdout.contains("呃。"))
}

///|
test "a bad timestamp returns a line-numbered error" {
  let outcome = run_cli(
    ["check", "bad.srt"],
    "1\n00:00:91,100 --> 00:00:01,040\n你好\n",
  )
  assert_eq(outcome.code, 1)
  assert_true(outcome.stderr.contains("第 2 行"))
}

///|
test "an empty subtitle file keeps the editor empty-file message" {
  let outcome = run_cli(["check", "empty.srt"], "\n\n")
  assert_eq(outcome.code, 1)
  assert_true(outcome.stderr.contains("这份字幕是空的"))
}
