use serde_json::{Value, json};
use std::{
    io::Write,
    process::{Command, Stdio},
};

#[test]
fn model_parser_reads_stdin_without_a_switch_or_credentials() {
    for (response, expected) in [
        (
            r#"{"data":[{"id":"future","reasoning_efforts":["medium"],"instructions":"private"}]}"#,
            json!({"available":["future"],"capabilities":{"future":{"levels":["medium"]}}}),
        ),
        ("<html>private</html>", Value::Null),
        (r#"{"data":[]}"#, Value::Null),
    ] {
        let mut child = Command::new(env!("CARGO_BIN_EXE_easy-switch-helper"))
            .arg("--parse-models")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(response.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        let value: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert!(!value.to_string().contains("private"));
        assert_eq!(output.status.success(), !expected.is_null());
        if expected.is_null() {
            assert_eq!(value["type"], "error");
        } else {
            assert_eq!(value, expected);
        }
    }
}
