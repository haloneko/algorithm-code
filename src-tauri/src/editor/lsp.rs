//! A serialized LSP client for single-file, pull-based diagnostics.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io,
    process::{Command, Stdio},
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout},
};

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Position {
    pub line: usize,
    pub character: usize,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Range {
    pub start: Position,
    pub end: Position,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Diagnostic {
    pub range: Range,
    pub severity: u8,
    pub code: String,
    pub message: String,
    pub source: String,
}

pub(super) struct Client {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    id: u64,
    language: &'static str,
    uri: &'static str,
    version: u64,
}

// Bound both the headers and the payload, even for a broken server on PATH.
async fn read_message(output: &mut (impl AsyncBufRead + Unpin)) -> io::Result<Value> {
    let mut headers = output.take(8192);
    let mut length = None;
    loop {
        let mut line = String::new();
        if headers.read_line(&mut line).await? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let size = length
        .filter(|size| *size <= 4 * 1024 * 1024)
        .ok_or(io::ErrorKind::InvalidData)?;
    let mut body = vec![0; size];
    output.read_exact(&mut body).await?;
    Ok(serde_json::from_slice(&body)?)
}

impl Client {
    pub async fn start(
        command: Command,
        options: Value,
        language: &'static str,
        uri: &'static str,
    ) -> io::Result<Self> {
        let mut child = tokio::process::Command::from(command)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let mut client = Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            id: 0,
            language,
            uri,
            version: 0,
        };
        let result = client
            .request(
                "initialize",
                json!({
                    "processId": std::process::id(),
                    "rootUri": null,
                    "capabilities": {
                        "general": { "positionEncodings": ["utf-16"] },
                        "textDocument": { "diagnostic": {} }
                    },
                    "initializationOptions": options
                }),
            )
            .await?;
        let capabilities = &result["capabilities"];
        if capabilities["diagnosticProvider"].is_null()
            || capabilities["positionEncoding"]
                .as_str()
                .is_some_and(|s| s != "utf-16")
        {
            return Err(io::ErrorKind::Unsupported.into());
        }
        client.notify("initialized", json!({})).await?;
        Ok(client)
    }

    async fn send(&mut self, message: Value) -> io::Result<()> {
        let body = serde_json::to_vec(&message)?;
        let header = format!("Content-Length: {}\r\n\r\n", body.len());
        self.input.write_all(header.as_bytes()).await?;
        self.input.write_all(&body).await?;
        self.input.flush().await
    }

    async fn notify(&mut self, method: &str, params: Value) -> io::Result<()> {
        self.send(json!({"jsonrpc": "2.0", "method": method, "params": params}))
            .await
    }

    async fn request(&mut self, method: &str, params: Value) -> io::Result<Value> {
        self.id += 1;
        self.send(json!({"jsonrpc": "2.0", "method": method, "params": params, "id": self.id}))
            .await?;
        loop {
            let mut response = read_message(&mut self.output).await?;
            if response.get("id").is_none() {
                continue; // Server notification, e.g. window/logMessage.
            }
            if response.get("method").is_some() {
                self.send(json!({"jsonrpc":"2.0", "id":response["id"],
                    "error":{"code":-32601, "message":"Method not supported"}}))
                    .await?;
                continue;
            }
            if response["id"] != self.id || response.get("result").is_none() {
                return Err(io::ErrorKind::InvalidData.into());
            }
            return Ok(response["result"].take());
        }
    }

    // Each request owns the scratch document until its response arrives. No paths or
    // buffers from other tabs are exposed to the server, even for unsaved drafts.
    pub async fn diagnostics(&mut self, source: &str) -> io::Result<Vec<Diagnostic>> {
        self.version += 1;
        let version = self.version;
        let uri = self.uri;
        if version == 1 {
            self.notify(
                "textDocument/didOpen",
                json!({"textDocument": {
                    "languageId": self.language, "uri": uri, "version": version, "text": source
                }}),
            )
            .await?;
        } else {
            self.notify(
                "textDocument/didChange",
                json!({
                    "textDocument": {"uri": uri, "version": version},
                    "contentChanges": [{"text": source}]
                }),
            )
            .await?;
        }
        let mut report = self
            .request(
                "textDocument/diagnostic",
                json!({
                    "textDocument": {"uri": uri}
                }),
            )
            .await?;
        let items = report.get_mut("items").ok_or(io::ErrorKind::InvalidData)?;
        Ok(serde_json::from_value(items.take())?)
    }

    pub async fn shutdown(mut self) -> io::Result<()> {
        self.notify(
            "textDocument/didClose",
            json!({"textDocument":{"uri":self.uri}}),
        )
        .await?;
        self.request("shutdown", Value::Null).await?;
        self.notify("exit", Value::Null).await?;
        self.child.wait().await?;
        Ok(())
    }
}
