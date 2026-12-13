"""Single-document, full-sync language server for the bundled Python checker."""

import json
import sys


def _messages(stream):
    for header in stream:
        length = 0
        while header.strip():
            name, _, value = header.partition(b":")
            if name.lower() == b"content-length":
                length = int(value)
            header = stream.readline()
        yield json.loads(stream.read(length))


def serve(check):
    source = ""
    for request in _messages(sys.stdin.buffer):
        method = request["method"]
        params = request.get("params")
        reply = {"jsonrpc": "2.0", "id": request.get("id")}
        if method == "initialize":
            reply["result"] = {"capabilities": {
                "positionEncoding": "utf-16",
                "textDocumentSync": 1,
                "diagnosticProvider": {"interFileDependencies": False, "workspaceDiagnostics": False},
            }}
        elif method == "textDocument/didOpen":
            source = params["textDocument"]["text"]
        elif method == "textDocument/didChange":
            source = params["contentChanges"][-1]["text"]
        elif method == "textDocument/diagnostic":
            try:
                reply["result"] = {"kind": "full", "items": check(source)}
            except (ValueError, OverflowError, RecursionError):
                reply["error"] = {"code": -32603, "message": "Cannot analyze draft"}
        elif method == "textDocument/didClose":
            source = ""
        elif method == "shutdown":
            reply["result"] = None
        elif method == "exit":
            return
        elif "id" in request:
            reply["error"] = {"code": -32601, "message": "Method not supported"}
        if "id" in request:
            body = json.dumps(reply).encode("utf-8")
            sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
            sys.stdout.buffer.flush()
