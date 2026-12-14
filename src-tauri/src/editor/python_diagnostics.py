"""Static diagnostics for installations without Pyright. Never run the draft."""

import builtins
import dis
from types import CodeType


def _diagnostic(code, message, line, text, start, end):
    def position(column):
        units = len(text[:column].encode("utf-16-le")) // 2
        return {"line": line, "character": units}

    return {
        "range": {"start": position(start), "end": position(end)},
        "severity": 1, "source": "Python", "code": code, "message": message,
    }


def _columns(text, start, end):
    # CPython instruction locations are UTF-8 byte offsets.
    data = text.encode("utf-8")
    return len(data[:start].decode("utf-8", "ignore")), len(data[:end].decode("utf-8", "ignore"))


def _syntax_error(lines, error):
    line = max(0, min(len(lines), error.lineno or 1) - 1)
    text = lines[line]
    start = max(0, (error.offset or 1) - 1)
    end = max(0, (getattr(error, "end_offset", None) or 1) - 1)
    if error.text is None:
        # Errors from the compiler (e.g. a top-level return) use byte offsets.
        start, end = _columns(text, start, end)
    if getattr(error, "end_lineno", None) and error.end_lineno > line + 1:
        end = len(text)
    # A missing colon or suite can point beyond the last visible character.
    while line and not text.strip():
        line -= 1
        text = lines[line]
        start = len(text)
    start = min(start, max(0, len(text.rstrip()) - 1))
    end = min(len(text), max(start + 1, end))
    return _diagnostic("invalid-syntax", error.msg, line, text, start, end)


def _undefined_names(module, lines):
    # Let the compiler resolve parameters, closures and comprehensions.
    known = set(vars(builtins)) | {
        "__file__", "__cached__", "__builtins__", "__annotations__",
        # The isolated checker skips site, but normal Python runs provide these.
        "exit", "quit", "help", "copyright", "credits", "license",
    }
    scopes = [module]
    global_writes = set()
    reads = []
    for scope in scopes:
        scopes.extend(value for value in scope.co_consts if isinstance(value, CodeType))
        local = set()
        # A module-level read happens immediately. A function can reference a
        # global declared further down, including the function itself.
        namespace = global_writes if scope is module else known
        line = scope.co_firstlineno
        for op in dis.get_instructions(scope):
            line = getattr(op, "line_number", None) or op.starts_line or line
            if op.opname == "IMPORT_STAR" or (
                op.opname == "CALL_INTRINSIC_1" and op.argrepr == "INTRINSIC_IMPORT_STAR"
            ):
                return []  # The exported names cannot be known without importing.
            if op.opname == "STORE_NAME" and scope is module:
                known.add(op.argval)
            elif op.opname in ("STORE_NAME", "STORE_FAST"):
                local.add(op.argval)
            elif op.opname == "STORE_GLOBAL":
                global_writes.add(op.argval)
                known.add(op.argval)
            elif op.opname == "LOAD_FAST_CHECK" and op.argval not in local:
                reads.append(("F823", op.argval, (), line, op.positions))
            elif op.opname in ("LOAD_NAME", "LOAD_GLOBAL") and op.argval not in known:
                if op.opname == "LOAD_NAME" and op.argval in local:
                    continue
                reads.append(("F821", op.argval, namespace, line, getattr(op, "positions", None)))

    result = {}
    for code, name, namespace, line, pos in reads:
        if name in namespace:
            continue
        if pos and pos.col_offset is not None:
            line = pos.lineno
            text = lines[line - 1]
            start, end = _columns(text, pos.col_offset, pos.end_col_offset)
        else:
            # Before Python 3.11 only the line number was available.
            text = lines[line - 1]
            if text.count(name) != 1:
                continue
            start = text.index(name)
            end = start + len(name)
        label = text[start:end]
        if not label.isidentifier():
            continue
        message = (f"Local variable `{label}` referenced before assignment"
                   if code == "F823" else f"Undefined name `{label}`")
        result[line, start] = _diagnostic(code, message, line - 1, text, start, end)
        if len(result) >= 512:
            break
    return [result[key] for key in sorted(result)]


def diagnostics(source):
    lines = source.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    try:
        module = compile(source, "<draft>", "exec", dont_inherit=True)
    except SyntaxError as error:
        return [_syntax_error(lines, error)]
    return _undefined_names(module, lines)
