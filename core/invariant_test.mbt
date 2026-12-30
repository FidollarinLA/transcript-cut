///|
/// Fixed-seed LCG so randomized cases stay reproducible across backends.
priv struct Rng {
  mut state : UInt64
}

///|
fn Rng::new(seed : UInt64) -> Rng {
  { state: seed, }
}

///|
fn Rng::next(self : Rng) -> UInt64 {
  self.state = self.state * 6364136223846793005UL + 1UL
  self.state
}

///|
fn Rng::int64(self : Rng, limit : Int64) -> Int64 {
  if limit <= 0L {
    abort("limit must be positive")
  }
  (self.next() % limit.reinterpret_as_uint64()).reinterpret_as_int64() &
  0x7fffffffffffffffL
}

///|
fn Rng::int(self : Rng, limit : Int32) -> Int32 {
  self.int64(limit.to_int64()).to_int()
}

///|
fn cut_op(start_us : Int64, end_us : Int64) -> @core.Operation {
  { kind: "cut", span_id: "", start_us, end_us, text: "", }
}

///|
fn assert_plan_invariants(
  plan : @core.Plan,
  duration_us : Int64,
  rng : Rng,
) -> Unit raise {
  // Kept segments are ordered, positive, and do not overlap.
  let mut kept_total = 0L
  for i, segment in plan.kept {
    assert_true(segment.start_us >= 0L)
    assert_true(segment.end_us > segment.start_us)
    assert_true(segment.end_us <= duration_us)
    if i > 0 {
      assert_true(plan.kept[i - 1].end_us <= segment.start_us)
      assert_true(plan.kept[i - 1].start_us < segment.start_us)
    }
    kept_total = kept_total + segment.duration()
  }

  // Deleted ranges are ordered, positive, and do not overlap.
  let mut deleted_total = 0L
  for i, cut in plan.deleted {
    assert_true(cut.start_us >= 0L)
    assert_true(cut.end_us > cut.start_us)
    assert_true(cut.end_us <= duration_us)
    if i > 0 {
      assert_true(plan.deleted[i - 1].end_us <= cut.start_us)
    }
    deleted_total = deleted_total + cut.duration()
  }

  // Kept plus removed ranges equal the whole clip.
  assert_eq(kept_total + deleted_total, duration_us)
  assert_eq(plan.output_duration_us, kept_total)
  let tiles : Array[@core.Interval] = []
  for cut in plan.deleted {
    tiles.push(cut)
  }
  for segment in plan.kept {
    tiles.push(segment.to_interval())
  }
  tiles.sort_by((a, b) => a.start_us.compare(b.start_us))
  let mut cursor = 0L
  for tile in tiles {
    assert_eq(tile.start_us, cursor)
    cursor = tile.end_us
  }
  assert_eq(cursor, duration_us)

  // Time mapping round-trips on kept source points and every output point sample.
  fn check_source(source_us : Int64) -> Unit raise {
    match plan.source_to_output(source_us) {
      Some(output_us) => {
        assert_true(output_us >= 0L)
        assert_true(output_us < plan.output_duration_us)
        assert_eq(plan.output_to_source(output_us), Some(source_us))
      }
      None =>
        if source_us >= 0L && source_us < duration_us {
          assert_true(plan.is_deleted(source_us))
        }
    }
  }

  fn check_output(output_us : Int64) -> Unit raise {
    match plan.output_to_source(output_us) {
      Some(source_us) =>
        assert_eq(plan.source_to_output(source_us), Some(output_us))
      None =>
        assert_true(output_us < 0L || output_us >= plan.output_duration_us)
    }
  }

  check_source(0L)
  check_source(duration_us - 1L)
  check_source(duration_us)
  check_output(0L)
  if plan.output_duration_us > 0L {
    check_output(plan.output_duration_us - 1L)
  }
  check_output(plan.output_duration_us)
  for segment in plan.kept {
    check_source(segment.start_us)
    check_source(segment.end_us - 1L)
    check_output(segment.output_start_us)
    check_output(segment.output_end_us() - 1L)
  }
  for _ in 0..<8 {
    check_source(rng.int64(duration_us))
    if plan.output_duration_us > 0L {
      check_output(rng.int64(plan.output_duration_us))
    }
  }

  // Output subtitles stay within the clip.
  for caption in plan.captions {
    assert_true(caption.start_us >= 0L)
    assert_true(caption.end_us > caption.start_us)
    assert_true(caption.end_us <= plan.output_duration_us)
  }
}

///|
fn assert_same_plan(left : @core.Plan, right : @core.Plan) -> Unit raise {
  assert_eq(left.output_duration_us, right.output_duration_us)
  assert_eq(left.deleted.length(), right.deleted.length())
  assert_eq(left.kept.length(), right.kept.length())
  assert_eq(left.captions.length(), right.captions.length())
  assert_eq(left.partial_span_ids.length(), right.partial_span_ids.length())
  assert_eq(left.srt, right.srt)
  for i, cut in left.deleted {
    assert_eq(cut.start_us, right.deleted[i].start_us)
    assert_eq(cut.end_us, right.deleted[i].end_us)
  }
  for i, segment in left.kept {
    assert_eq(segment.start_us, right.kept[i].start_us)
    assert_eq(segment.end_us, right.kept[i].end_us)
    assert_eq(segment.output_start_us, right.kept[i].output_start_us)
  }
  for i, caption in left.captions {
    assert_eq(caption.id, right.captions[i].id)
    assert_eq(caption.start_us, right.captions[i].start_us)
    assert_eq(caption.end_us, right.captions[i].end_us)
    assert_eq(caption.text, right.captions[i].text)
  }
}

///|
fn random_spans(rng : Rng, duration_us : Int64) -> Array[@core.Span] {
  let count = rng.int(8)
  let spans : Array[@core.Span] = []
  let mut cursor = 0L
  for i in 0..<count {
    if cursor >= duration_us {
      break
    }
    let start = cursor + rng.int64(duration_us - cursor)
    if start >= duration_us {
      break
    }
    let end = start + 1L + rng.int64(duration_us - start)
    spans.push({ id: "s\{i}", start_us: start, end_us: end, text: "句\{i}", })
    cursor = start
  }
  spans
}

///|
test "fixed-seed random plans keep clip coverage, mapping, captions, and undo/redo" {
  let rng = Rng::new(20261229UL)
  for case_index in 0..<1200 {
    let duration_us = 1L + rng.int64(12_000_000L)
    let spans = random_spans(rng, duration_us)
    let mut history = @core.History::new()
    let cuts = rng.int(7)
    for _ in 0..<cuts {
      let start = rng.int64(duration_us)
      let end = start + 1L + rng.int64(duration_us - start)
      history = history.apply(cut_op(start, end))
    }
    let planned = @core.plan(duration_us, spans, history).plan
    assert_plan_invariants(planned, duration_us, rng)

    // Undo then redo restores the same plan.
    let restored = @core.plan(duration_us, spans, history.undo().redo()).plan
    assert_same_plan(planned, restored)

    // A no-cut plan still covers the clip.
    if case_index % 17 == 0 {
      let intact = @core.plan(duration_us, spans, @core.History::new()).plan
      assert_plan_invariants(intact, duration_us, rng)
      assert_eq(intact.kept.length(), 1)
      assert_eq(intact.output_duration_us, duration_us)
    }
  }
}
