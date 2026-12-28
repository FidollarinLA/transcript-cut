///|
fn seg(
  start_us : Int64,
  end_us : Int64,
  output_start_us : Int64,
) -> @core.Segment {
  { start_us, end_us, output_start_us, }
}

///|
test "format-equivalent export filters for one CFR keep" {
  let kept : Array[@core.Segment] = [seg(0L, 2_000_000L, 0L)]
  let frames : Array[Int64] = [0L, 40_000L, 80_000L, 120_000L, 160_000L]
  let filter = @core.export_filter_complex(kept, 0, 1, 2_000_000L, frames)
  assert_false(@core.is_variable_frame_rate(frames))
  assert_true(filter.contains("tpad=stop_mode=clone:stop=-1"))
  assert_false(filter.contains("fps=60"))
  assert_true(filter.contains("trim=duration=2.000000[outv]"))
  assert_true(filter.contains("[0:1]atrim=start=0.000000:end=2.000000"))
  assert_false(filter.contains("asplit="))
}

///|
test "forty adjacent kept segments emit asplit and concat" {
  let kept : Array[@core.Segment] = []
  for i = 0; i < 40; i = i + 1 {
    let start = i.to_int64() * 240_000L
    kept.push(seg(start, start + 75_000L, i.to_int64() * 75_000L))
  }
  let frames : Array[Int64] = []
  for t = 0; t < 12_000_000; t = t + 40_000 {
    frames.push(t.to_int64())
  }
  let filter = @core.export_filter_complex(kept, 0, 1, 3_000_000L, frames)
  assert_false(@core.is_variable_frame_rate(frames))
  assert_true(filter.contains("[0:1]asplit=40"))
  assert_true(filter.contains("concat=n=40:v=0:a=1"))
  assert_true(filter.contains("tpad=stop_mode=clone:stop=-1"))
  assert_true(filter.contains("trim=duration=3.000000[outv]"))
}

///|
test "VFR hold keeps the on-screen frame and may pad the tail" {
  let kept : Array[@core.Segment] = [seg(2_200_000L, 2_400_000L, 0L)]
  let frames : Array[Int64] = [0L, 40_000L, 80_000L, 2_000_000L, 3_000_000L]
  @core.validate_video_frames(kept, frames, 6_000_000L)
  assert_true(@core.is_variable_frame_rate(frames))
  let filter = @core.export_filter_complex(kept, 0, 1, 200_000L, frames)
  // Lead PTS is 2_000_000, so select starts at 1_999_999.
  assert_true(filter.contains("gte(pts\\,1999999)*lt(pts\\,2400000)"))
  assert_true(filter.contains("fps=60"))
  assert_true(filter.contains("trim=duration=0.200000[outv]"))
}

///|
test "validate_video_frames accepts a hold and rejects a range after the track" {
  let held : Array[@core.Segment] = [seg(2_200_000L, 2_400_000L, 0L)]
  let frames : Array[Int64] = [0L, 1_000_000L, 2_000_000L, 3_000_000L]
  @core.validate_video_frames(held, frames, 6_000_000L)

  let after : Array[@core.Segment] = [seg(4_200_000L, 5_000_000L, 0L)]
  let mut caught = false
  @core.validate_video_frames(after, frames, 4_000_000L) catch {
    @core.Invalid(msg) => {
      caught = true
      assert_eq(
        msg, "第 1 个保留片段没有视频帧，请扩大区间或调整切点",
      )
    }
  }
  assert_true(caught)
}

///|
test "validate_export_output matches the previous JS limits" {
  let mut caught = false
  @core.validate_export_output([], 25.0) catch {
    @core.Invalid(msg) => {
      caught = true
      assert_eq(msg, "成片没有保留片段")
    }
  }
  assert_true(caught)

  let short : Array[@core.Segment] = [seg(0L, 10_000L, 0L)]
  caught = false
  @core.validate_export_output(short, 25.0) catch {
    @core.Invalid(msg) => {
      caught = true
      assert_eq(
        msg, "有保留片段短于平均一帧，请调整切点后导出",
      )
    }
  }
  assert_true(caught)

  let many : Array[@core.Segment] = []
  for i = 0; i < 101; i = i + 1 {
    many.push(seg(i.to_int64() * 50_000L, i.to_int64() * 50_000L + 40_000L, 0L))
  }
  caught = false
  @core.validate_export_output(many, 25.0) catch {
    @core.Invalid(msg) => {
      caught = true
      assert_eq(msg, "当前版本最多导出 100 个保留片段")
    }
  }
  assert_true(caught)

  @core.validate_export_output([seg(0L, 40_000L, 0L)], 25.0)
}

///|
test "dispatch export_plan returns filter_complex" {
  let json_in =
    #|{"action":"export_plan","kept":[{"start_us":"0","end_us":"2000000","output_start_us":"0"}],"video_index":0,"audio_index":1,"output_duration_us":"2000000","frame_times":["0","40000","80000","120000","160000"]}
  let json_out = @core.dispatch(json_in)
  assert_true(json_out.contains("filter_complex"))
  assert_true(json_out.contains("trim=duration=2.000000[outv]"))
  assert_true(json_out.contains("-fps_mode"))
  assert_true(json_out.contains("vfr"))
}

///|
test "unequal track length pads only the missing tail" {
  let kept : Array[@core.Segment] = [seg(0L, 5_000_000L, 0L)]
  let frames : Array[Int64] = [0L, 1_000_000L, 2_000_000L, 3_000_000L]
  let filter = @core.export_filter_complex(kept, 0, 1, 5_000_000L, frames)
  assert_false(@core.is_variable_frame_rate(frames))
  assert_true(filter.contains("tpad=stop_mode=clone:stop=-1"))
  assert_true(filter.contains("trim=duration=5.000000[outv]"))
}

///|
test "is_variable_frame_rate ignores millisecond jitter and catches a hold" {
  assert_false(@core.is_variable_frame_rate([0L, 40_000L]))
  assert_false(
    @core.is_variable_frame_rate([0L, 40_000L, 80_000L, 121_000L, 160_000L]),
  )
  assert_true(
    @core.is_variable_frame_rate([0L, 40_000L, 80_000L, 1_080_000L, 1_120_000L]),
  )
}
