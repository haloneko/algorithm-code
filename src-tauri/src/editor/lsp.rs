//! Serialized LSP requests for one shared, versioned scratch document.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io,
    process::{Command, Stdio},
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout},
    sync::{mpsc, Mutex},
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
    #[serde(default)]
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub source: String,
}

pub(super) struct Client {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    id: u64,
    language: &'static str,
    uri: String,
    pull: bool,
    version: u64,
    draft: String,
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
        uri: &str,
        locale: &str,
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
            uri: uri.to_owned(),
            pull: false,
            version: 0,
            draft: String::new(),
        };
        let result = client
            .request(
                "initialize",
                json!({
                    "processId": std::process::id(),
                    "rootUri": null,
                    "locale": locale,
                    "capabilities": {
                        "general": { "positionEncodings": ["utf-16"] },
                        "textDocument": {
                            "diagnostic": {}, "publishDiagnostics": {"versionSupport": true},
                            "completion": {"completionItem": {"snippetSupport": false}},
                            "signatureHelp": {"signatureInformation": {"parameterInformation": {"labelOffsetSupport": true}}}
                        }
                    },
                    "initializationOptions": if language == "python" { Value::Null } else { options.clone() }
                }),
            )
            .await?;
        let capabilities = &result["capabilities"];
        client.pull = !capabilities["diagnosticProvider"].is_null();
        if capabilities["positionEncoding"]
            .as_str()
            .is_some_and(|s| s != "utf-16")
        {
            return Err(io::ErrorKind::Unsupported.into());
        }
        client.notify("initialized", json!({})).await?;
        if language == "python" && !options.is_null() {
            client
                .notify(
                    "workspace/didChangeConfiguration",
                    json!({"settings": options}),
                )
                .await?;
        }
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

    async fn receive(&mut self) -> io::Result<Value> {
        loop {
            let response = read_message(&mut self.output).await?;
            if response.get("id").is_none() || response.get("method").is_none() {
                return Ok(response);
            }
            self.send(json!({"jsonrpc":"2.0", "id":response["id"],
                "error":{"code":-32601, "message":"Method not supported"}}))
                .await?;
        }
    }

    async fn request(&mut self, method: &str, params: Value) -> io::Result<Value> {
        self.id += 1;
        self.send(json!({"jsonrpc": "2.0", "method": method, "params": params, "id": self.id}))
            .await?;
        loop {
            let mut response = self.receive().await?;
            if response.get("id").is_none() {
                continue; // Server notification, e.g. window/logMessage.
            }
            if response["id"] != self.id || response.get("result").is_none() {
                return Err(io::ErrorKind::InvalidData.into());
            }
            return Ok(response["result"].take());
        }
    }

    // Each request owns the scratch document until its response arrives. No paths or
    // buffers from other tabs are exposed to the server, even for unsaved drafts.
    async fn sync(&mut self, source: &str) -> io::Result<()> {
        self.version += 1;
        let version = self.version;
        let uri = self.uri.clone();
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
        if self.language == "cpp" {
            self.draft.clear();
            self.draft.push_str(source);
        }
        Ok(())
    }

    pub async fn at_position(
        &mut self,
        source: &str,
        method: &str,
        position: Position,
    ) -> io::Result<Value> {
        if self.version == 0 || self.draft != source {
            self.sync(source).await?;
        }
        self.request(
            method,
            json!({
                "textDocument": {"uri": self.uri}, "position": position
            }),
        )
        .await
    }

    pub async fn diagnostics(&mut self, source: &str) -> io::Result<Vec<Diagnostic>> {
        // A previous request can have consumed the notification for this text.
        self.sync(source).await?;
        let version = self.version;
        let uri = self.uri.clone();
        if !self.pull {
            return self.published(version).await;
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

    async fn published(&mut self, version: u64) -> io::Result<Vec<Diagnostic>> {
        loop {
            let mut response = self.receive().await?;
            if response["method"] != "textDocument/publishDiagnostics" {
                continue;
            }
            let params = &mut response["params"];
            if params["version"].as_u64().is_some_and(|v| v != version) {
                continue;
            }
            let Some(uri) = params["uri"].as_str() else {
                continue;
            };
            if uri != self.uri
                && tauri::Url::parse(uri)
                    .ok()
                    .and_then(|u| u.to_file_path().ok())
                    != tauri::Url::parse(&self.uri)
                        .ok()
                        .and_then(|u| u.to_file_path().ok())
            {
                continue;
            }
            let items = params
                .get_mut("diagnostics")
                .ok_or(io::ErrorKind::InvalidData)?;
            return Ok(serde_json::from_value(items.take())?);
        }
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

pub(super) type Reply = Option<Vec<Diagnostic>>;

pub(super) struct Worker<T>(Mutex<Option<mpsc::Sender<T>>>);

impl<T> Default for Worker<T> {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

impl<T: Send + 'static> Worker<T> {
    pub async fn restart(&self) {
        self.0.lock().await.take();
    }

    pub async fn send<F>(
        &self,
        request: T,
        worker: fn(mpsc::Receiver<T>) -> F,
    ) -> Result<(), String>
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let mut worker_tx = self.0.lock().await;
        let pending = match worker_tx.as_ref() {
            Some(tx) => tx.send(request).await.err().map(|err| err.0),
            None => Some(request),
        };
        if let Some(request) = pending {
            let (tx, rx) = mpsc::channel(8);
            tx.try_send(request).map_err(|err| err.to_string())?;
            *worker_tx = Some(tx);
            tauri::async_runtime::spawn(worker(rx));
        }
        Ok(())
    }
}
