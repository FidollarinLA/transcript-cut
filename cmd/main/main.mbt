///|
fn emit_stdout(text : String) -> Unit {
  if text.has_suffix("\n") {
    match text.strip_suffix("\n") {
      Some(body) => println(body.to_owned())
      None => println(text)
    }
  } else if text != "" {
    println(text)
  }
}

///|
fn emit_stderr(text : String) -> Unit {
  if text.has_suffix("\n") {
    match text.strip_suffix("\n") {
      Some(body) => eprintln(body.to_owned())
      None => eprintln(text)
    }
  } else if text != "" {
    eprintln(text)
  }
}

///|
fn finish(outcome : CliOutcome) -> Unit {
  emit_stdout(outcome.stdout)
  emit_stderr(outcome.stderr)
  if outcome.code != 0 {
    @env.exit(outcome.code)
  }
}

///|
fn main {
  let args = @env.args()
  match cli_path(args) {
    None => finish(run_cli(args, ""))
    Some(path) =>
      try {
        let input = @fs.read_file_to_string(path)
        finish(run_cli(args, input))
      } catch {
        @fs.IOError(message) => {
          eprintln("无法读取字幕文件：\{message}")
          @env.exit(1)
        }
      }
  }
}
