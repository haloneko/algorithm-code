import ast
import bdb
import operator
import io
import json
import os
import runpy
import sys
import traceback
import types
import typing
from collections import defaultdict, deque
from itertools import chain, islice

MAX_ROWS = 128
# A graph can have an expandable object per vertex and per edge. Page handles
# have a separate budget so large containers can still be read to the end.
MAX_REFERENCES = 65536
MAX_PAGES = 65536
MAX_REFERENCE_DEPTH = 32
VALUE_BUDGET = 320 * 1024
MAX_VALUE_TEXT = 8 * 1024
MAX_LABEL_TEXT = 256
INLINE_BUDGET = 32 * 1024
MISSING = object()

TYPE_NAME = type.__dict__["__name__"].__get__
TYPE_BASES = type.__dict__["__mro__"].__get__
TYPE_DICT = type.__dict__["__dict__"].__get__
MODULE_FIELDS = types.ModuleType.__dict__["__dict__"].__get__
FUNCTION_KINDS = (
    types.FunctionType, types.BuiltinFunctionType, types.MethodType,
    types.MethodDescriptorType, types.WrapperDescriptorType,
)
CONTAINER_KINDS = (list, tuple, deque, set, frozenset, dict)
BUILTIN_MODULE_NAMES = frozenset(sys.builtin_module_names)


def container_base(kind):
    # Match built-in containers and their subclasses without invoking draft protocols.
    if any(kind is builtin for builtin in CONTAINER_KINDS):
        return kind
    bases = TYPE_BASES(kind)
    for builtin in CONTAINER_KINDS:
        if any(base is builtin for base in bases):
            return builtin
    return None


def container_length(value, base):
    return base.__len__(value)


def container_items(value, base):
    if base is dict:
        return dict.items(value)
    return base.__iter__(value)

# Recognize standard aliases by identity without invoking a draft object's repr.
TYPING_ALIASES = {
    id(value): (value, f"typing.{name}")
    for name, value in vars(typing).items()
    if name in typing.__all__ and any(base is type(typing.List) for base in TYPE_BASES(type(value)))
}


def redirect_program_streams():
    commands = os.fdopen(os.dup(0), "r", encoding="utf-8")
    responses = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
    for stream, filename, mode in (
        (0, "input.txt", "rb"),
        (1, "output.txt", "wb"),
        (2, "error.txt", "wb"),
    ):
        with open(filename, mode) as file:
            os.dup2(file.fileno(), stream)
    sys.stdin = open(0, "r", encoding="utf-8", closefd=False)
    sys.stdout = open(1, "w", encoding="utf-8", errors="backslashreplace", buffering=1, closefd=False)
    sys.stderr = open(2, "w", encoding="utf-8", errors="backslashreplace", buffering=1, closefd=False)
    return commands, responses


class ProgramInput(io.RawIOBase):
    """Request input only when the draft reads beyond its buffered bytes."""

    def __init__(self, commands, responses):
        self.commands = commands
        self.responses = responses
        self.pending = memoryview(b"")
        self.eof = False

    def readable(self):
        return True

    def readinto(self, buffer):
        if self.eof or not buffer:
            return 0
        if not self.pending:
            sys.stdout.flush()
            sys.stderr.flush()
            self.responses.write('{"input":true}\n')
            reply = self.commands.readline()
            text = json.loads(reply)["input"] if reply else None
            if text is None:
                self.eof = True
                return 0
            self.pending = memoryview(text.encode("utf-8"))
        size = min(len(buffer), len(self.pending))
        buffer[:size] = self.pending[:size]
        self.pending = self.pending[size:]
        return size


def is_class(kind):
    return any(base is type for base in TYPE_BASES(kind))


def namespace_group(name, value):
    if name.startswith("__") and name.endswith("__"):
        return "special"
    kind = type(value)
    if any(kind is function for function in FUNCTION_KINDS):
        return "function"
    if is_class(kind):
        return "class"
    return None


def value_preview(value, depth=0):
    kind = type(value)
    if kind is str or kind is bytes:
        limit = 80 if depth else MAX_VALUE_TEXT
        return repr(value[:limit]) + ("…" if len(value) > limit else "")
    if any(kind is builtin for builtin in (bool, int, float, complex, type(None))):
        try:
            return repr(value)
        except ValueError:
            return "…"
    if kind is types.BuiltinFunctionType:
        return "".join(("<built-in ", value.__qualname__, ">"))
    if kind is types.FunctionType:
        return "".join(("<function ", value.__qualname__, ">"))
    if kind is types.MethodType:
        function = value.__func__
        name = function.__qualname__ if type(function) is types.FunctionType else TYPE_NAME(type(function))
        return "".join(("<bound method ", name, ">"))
    if kind is types.ModuleType:
        metadata = {
            name: item for name, item in MODULE_FIELDS(value).items()
            if type(name) is str and name in ("__name__", "__file__") and type(item) is str
        }
        name = metadata.get("__name__", "?")
        origin = metadata.get("__file__")
        if origin:
            return f"<module {name!r} from {origin!r}>"
        return f"<module {name!r} (built-in)>" if name in BUILTIN_MODULE_NAMES else f"<module {name!r}>"
    if is_class(kind):
        return "".join(("<class ", TYPE_NAME(value), ">"))
    base = container_base(kind)
    if base is None:
        alias = TYPING_ALIASES.get(id(value))
        if alias is not None:
            return alias[1]
        fields = []
        if depth < 2:
            try:
                for index, (name, item) in enumerate(child_items(value) or ()):
                    if index == 8:
                        fields.append("…")
                        break
                    fields.append(f"{name}={value_preview(item, depth + 1)}")
            except Exception:
                fields = []
        if fields:
            return f"{TYPE_NAME(kind)}({', '.join(fields)})"
        return "".join(("<", TYPE_NAME(kind), ">"))
    left, right = {
        list: ("[", "]"),
        deque: ("deque([", "])"),
        tuple: ("(", ")"),
        set: ("{", "}"),
        frozenset: ("frozenset({", "})"),
        dict: ("{", "}"),
    }[base]
    length = container_length(value, base)
    if depth >= 2 and length:
        return left + "…" + ("," if base is tuple and length == 1 else "") + right
    parts = []
    for index, item in enumerate(container_items(value, base)):
        if index == 8:
            parts.append("…")
            break
        if base is dict:
            key, item = item
            parts.append(value_preview(key, depth + 1) + ": " + value_preview(item, depth + 1))
        else:
            parts.append(value_preview(item, depth + 1))
    if (base is set or base is frozenset) and not parts:
        return f"{TYPE_NAME(kind)}()"
    return left + ", ".join(parts) + ("," if base is tuple and length == 1 else "") + right


def child_items(value):
    kind = type(value)
    base = container_base(kind)
    if base is not None:
        return (
            ((f"[{value_preview(key, 1)}]", item) for key, item in dict.items(value))
            if base is dict
            else ((f"[{index}]", item) for index, item in enumerate(container_items(value, base)))
        )
    if kind is types.ModuleType:
        return ((name, item) for name, item in MODULE_FIELDS(value).items() if type(name) is str)
    if kind is types.FunctionType:
        return None

    # Read the instance storage descriptor directly, bypassing custom attribute
    # access, properties, and representations defined by the running draft.
    bases = TYPE_BASES(kind)
    if any(base is type for base in bases):
        return None
    fields = None
    slots = []
    for base in bases:
        if "__slots__" in TYPE_DICT(base):
            slots.extend(
                (name, member) for name, member in TYPE_DICT(base).items()
                if type(name) is str and type(member) is types.MemberDescriptorType
                and member.__objclass__ is base and member.__name__ == name
            )
        descriptor = TYPE_DICT(base).get("__dict__")
        if type(descriptor) is types.GetSetDescriptorType and descriptor.__objclass__ is base:
            fields = descriptor.__get__(value, kind)
    items = None
    if type(fields) is dict and fields:
        items = ((name, item) for name, item in fields.items() if type(name) is str)
    if not slots:
        return items

    def slot_items():
        for name, member in slots:
            try:
                yield name, member.__get__(value, kind)
            except AttributeError:
                continue  # Uninitialized or deleted slot.

    return chain(items or (), slot_items())


def container_attributes(value):
    # Only exact built-in containers reach this path. Bind their native
    # descriptors directly so inspection never invokes draft-defined getters.
    kind = type(value)
    seen = set()
    for base in TYPE_BASES(kind):
        for name, attribute in TYPE_DICT(base).items():
            if name in seen:
                continue
            seen.add(name)
            if type(attribute) in (
                types.MethodDescriptorType, types.WrapperDescriptorType,
                types.ClassMethodDescriptorType, types.GetSetDescriptorType,
                types.MemberDescriptorType,
            ):
                attribute = attribute.__get__(value, kind)
            yield name, attribute


WATCH_OPERATORS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
    ast.BitAnd: operator.and_, ast.BitOr: operator.or_, ast.BitXor: operator.xor,
    ast.LShift: operator.lshift, ast.RShift: operator.rshift,
    ast.USub: operator.neg, ast.UAdd: operator.pos, ast.Invert: operator.invert,
    ast.Not: operator.not_, ast.Eq: operator.eq, ast.NotEq: operator.ne,
    ast.Lt: operator.lt, ast.LtE: operator.le, ast.Gt: operator.gt, ast.GtE: operator.ge,
}


def watch_value(frame, expression):
    # Interpret a small expression tree. Never eval a call, property or overloaded operator.
    def scalar(node):
        value = read(node)
        if type(value) not in (int, bool, float) or (type(value) is int and value.bit_length() > 4096):
            raise ValueError
        return value

    def read(node):
        if isinstance(node, ast.Name):
            if node.id in frame.f_locals:
                return frame.f_locals[node.id]
            return frame.f_globals[node.id]
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Attribute):
            fields = child_items(read(node.value))
            return next(value for key, value in fields if key == node.attr)
        if isinstance(node, ast.Subscript):
            value = read(node.value)
            index = read(node.slice)
            if type(index) not in (int, str, bytes, bool, float):
                raise ValueError
            base = container_base(type(value))
            if base is dict:
                return next(v for k, v in dict.items(value) if type(k) in (int, str, bytes, bool, float) and k == index)
            if base is list or base is tuple:
                return base.__getitem__(value, index)
            if type(value) in (deque, str, bytes, range):
                return value[index]
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "len":
            if len(node.args) == 1 and not node.keywords:
                value = read(node.args[0])
                base = container_base(type(value))
                if base is not None:
                    return container_length(value, base)
                if type(value) in (str, bytes, range):
                    return len(value)
        if isinstance(node, ast.UnaryOp):
            return WATCH_OPERATORS[type(node.op)](scalar(node.operand))
        if isinstance(node, ast.BinOp):
            left, right = scalar(node.left), scalar(node.right)
            if isinstance(node.op, ast.LShift) and right > 4096:
                raise ValueError
            return WATCH_OPERATORS[type(node.op)](left, right)
        if isinstance(node, ast.Compare):
            left = scalar(node.left)
            for op, operand in zip(node.ops, node.comparators):
                right = scalar(operand)
                if not WATCH_OPERATORS[type(op)](left, right):
                    return False
                left = right
            return True
        raise ValueError

    try:
        return value_preview(read(ast.parse(expression, mode="eval").body))[:1024]
    except Exception:
        return None


def frame_locals_type():
    # Python 3.13 introduced a native proxy before types exported its type.
    return type(sys._getframe().f_locals)


FRAME_LOCALS_TYPE = frame_locals_type()


def namespace_items(mapping):
    # Never call an arbitrary mapping's methods while inspecting a class body.
    if any(base is dict for base in TYPE_BASES(type(mapping))):
        items = dict.items(mapping)
    elif type(mapping) is FRAME_LOCALS_TYPE:
        items = mapping.items()
    else:
        return ()
    return ((name, value) for name, value in items if type(name) is str)


def limit_wire_text(text, limit):
    # The debugger transport limits encoded JSON rather than Unicode code points.
    text = str.__getitem__(text, slice(limit))
    text = str.encode(text, "utf-8", "backslashreplace").decode("utf-8")
    if len(json.dumps(text)) <= limit:
        return text
    low, high = 0, min(len(text), limit)
    while low < high:
        middle = (low + high + 1) // 2
        if len(json.dumps(text[:middle] + "…")) <= limit:
            low = middle
        else:
            high = middle - 1
    return text[:low] + "…"


class Variables:
    def __init__(self):
        self.references = {}
        self.reference_ids = {}
        self.attribute_ids = {}
        self.next_pages = {}
        self.cursors = {}
        self.locals = {}
        self.last_page = None
        self.next_reference = 1

    def reset(self):
        self.references.clear()
        self.reference_ids.clear()
        self.attribute_ids.clear()
        self.next_pages.clear()
        self.cursors.clear()
        self.locals.clear()
        self.last_page = None

    def frame(self, frame):
        # Re-reading f_locals may create a new proxy for the same paused frame.
        if frame not in self.locals:
            self.locals[frame] = frame.f_locals
        return {
            "globalsReference": self.reference(frame.f_globals, (), namespace=True),
            "variables": self.namespace(self.locals[frame]),
        }

    def namespace(self, mapping, ancestors=()):
        reference = self.reference(mapping, ancestors, namespace=True)
        return self.children(reference)

    def reference(self, value, ancestors, namespace=False, attributes=False):
        identity = id(value)
        if len(ancestors) >= MAX_REFERENCE_DEPTH or identity in ancestors:
            return None
        identifiers = self.attribute_ids if attributes else self.reference_ids
        key = (identity, ancestors, namespace)
        reference = identifiers.get(key)
        if reference is not None:
            return reference
        if not namespace and (
            len(identifiers) >= MAX_REFERENCES
            or (not attributes and child_items(value) is None)
        ):
            return None
        reference = self.next_reference
        self.next_reference += 1
        self.references[reference] = (value, (*ancestors, identity), namespace, attributes, 0)
        identifiers[key] = reference
        return reference

    def page(self, value, namespace, attributes, offset):
        kind = type(value)
        base = container_base(kind)
        if not namespace and not attributes and (base is list or base is tuple):
            length = container_length(value, base)
            end = min(offset + MAX_ROWS, length)
            return [(f"[{i}]", base.__getitem__(value, i)) for i in range(offset, end)], end < length

        # Keep one lookahead item and the original iterator for each open
        # mapping or set. An out-of-order request can restart at its offset.
        key = (id(value), namespace, attributes)
        cursor = self.cursors.pop(key, None)
        if cursor and cursor[0] == offset:
            _, first, items = cursor
            visible = [first]
        else:
            if attributes:
                source = container_attributes(value)
            else:
                source = namespace_items(value) if namespace else child_items(value)
            items = islice(source or (), offset, None)
            visible = []
        visible.extend(islice(items, MAX_ROWS - len(visible)))
        following = next(items, None)
        if following is not None:
            self.cursors[key] = (offset + MAX_ROWS, following, items)
        return visible, following is not None

    def children(self, reference):
        if self.last_page and self.last_page[0] == reference:
            return self.last_page[1]
        entry = self.references.get(reference)
        if entry is not None:
            value, ancestors, namespace, attributes, offset = entry
            try:
                visible, more = self.page(value, namespace, attributes, offset)
                grouped = namespace or attributes or type(value) is types.ModuleType
                result = self.rows(visible, ancestors, grouped)
                if more:
                    marker = {"name": "…", "value": "", "type": ""}
                    continuation = self.next_pages.get(reference)
                    if continuation is None and len(self.next_pages) < MAX_PAGES:
                        continuation = self.next_reference
                        self.next_reference += 1
                        self.next_pages[reference] = continuation
                        self.references[continuation] = (value, ancestors, namespace, attributes, offset + MAX_ROWS)
                    if continuation is not None:
                        marker["nextReference"] = continuation
                    result.append(marker)
                self.last_page = (reference, result)
                return result
            except RuntimeError:
                pass
        return {"invalidReference": "These variable children are no longer available."}

    def rows(self, visible, ancestors=(), namespace=False):
        value_limit = min(MAX_VALUE_TEXT, VALUE_BUDGET // max(1, len(visible)))
        result = []
        for name, value in visible:
            row = {"name": limit_wire_text(name, MAX_LABEL_TEXT)}
            try:
                kind = type(value)
                row["type"] = limit_wire_text(TYPE_NAME(kind), MAX_LABEL_TEXT)
                base = container_base(kind)
                container = base is not None
                if container:
                    row["length"] = container_length(value, base)
                if namespace:
                    group = namespace_group(name, value)
                    if group is not None:
                        row["group"] = group
                preview = (
                    f"dict({len(value)})"
                    if namespace and name == "__builtins__" and type(value) is dict
                    else value_preview(value)
                )
                row["value"] = limit_wire_text(preview, value_limit)
                reference = self.reference(value, ancestors)
                if reference is not None:
                    row["reference"] = reference
                    if container:
                        attributes_reference = self.reference(value, ancestors, attributes=True)
                        if attributes_reference is not None:
                            row["attributesReference"] = attributes_reference
            except Exception:
                row.setdefault("type", "")
                row.setdefault("value", "…")
            result.append(row)
        return result


def assignment_targets(tree):
    # Follow the syntax back to a name without evaluating keys or getters.
    targets = {}
    probes = {}
    reads = {}
    conditional = set()

    def add(index, line, target):
        while isinstance(target, (ast.Attribute, ast.Subscript)):
            target = target.value
        if not isinstance(target, ast.Name):
            return
        name = target.id
        if name.startswith("__") and name.endswith("__"):
            return
        names = index.setdefault(line, [])
        if len(names) < 8 and name not in names:
            names.append(name)

    for node in ast.walk(tree):
        if isinstance(node, (ast.For, ast.AsyncFor)) or (
            isinstance(node, (ast.If, ast.While)) and node.body[0].lineno == node.lineno
        ):
            conditional.add(node.lineno)
        if isinstance(node, (ast.Assign, ast.Delete)):
            bindings = node.targets
        elif isinstance(node, (ast.AugAssign, ast.For, ast.AsyncFor, ast.NamedExpr)):
            bindings = [node.target]
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            bindings = [node.target]
        else:
            bindings = ()
        for binding in bindings:
            for target in ast.walk(binding):
                if isinstance(target, (ast.Name, ast.Attribute, ast.Subscript)) and (
                    isinstance(target.ctx, ast.Store) or
                    isinstance(target.ctx, ast.Del) and not isinstance(target, ast.Name)
                ):
                    add(targets, target.lineno, target)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            add(probes, node.lineno, node.func.value)
        elif isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Load):
            # Reading a missing defaultdict key can insert a value.
            add(reads, node.lineno, node.value)
    return targets, probes, reads, conditional


class InlineHistory:
    def __init__(self, tree):
        self.targets, self.probes, self.reads, self.conditional = assignment_targets(tree)
        self.pending = {}
        self.rows = {}

    def line(self, frame):
        # A line event precedes execution. Finish the previous assignment in this
        # frame before bdb can pause here, even when continuing to a breakpoint.
        pending = self.pending.pop(frame, None)
        if pending:
            self.record(frame, *pending)
        line = frame.f_lineno
        names = self.targets.get(line, ())
        probes = self.probes.get(line, ())
        reads = self.reads.get(line, ())
        if not (names or probes or reads):
            return
        before = {}
        if probes or reads or line in self.conditional:
            mapping = frame.f_locals
            if type(mapping) is not dict and type(mapping) is not FRAME_LOCALS_TYPE:
                return
            candidates = names if line in self.conditional else ()
            for name in chain(candidates, probes, reads):
                if name in before or (name in names and line not in self.conditional):
                    continue
                value = self.lookup(frame, mapping, name)
                if value is MISSING or type(value) is types.ModuleType:
                    continue
                if name not in candidates and name not in probes and not any(
                    base is defaultdict for base in TYPE_BASES(type(value))
                ):
                    continue
                try:
                    before[name] = (id(value), None if type(value) is int else value_preview(value)[:80])
                except Exception:
                    continue
        if names or before:
            self.pending[frame] = (line, names, before)

    @staticmethod
    def lookup(frame, mapping, name):
        if name in mapping:
            return mapping[name]
        if name in frame.f_code.co_names and name in frame.f_globals:
            return frame.f_globals[name]
        return MISSING

    def record(self, frame, line, names, before):
        mapping = frame.f_locals
        if type(mapping) is not dict and type(mapping) is not FRAME_LOCALS_TYPE:
            return
        values = []
        for name in chain(names, (key for key in before if key not in names)):
            if len(values) >= 8:
                break
            value = self.lookup(frame, mapping, name)
            if value is MISSING:
                continue
            kind = type(value)
            try:
                if kind is int:
                    if before.get(name) == (id(value), None):
                        continue
                    # Small immutable counters need formatting only when paused.
                    values.append((name, "int", value if value.bit_length() <= 1024 else "…"))
                    continue
                if namespace_group(name, value) is not None:
                    continue
                # Freeze mutable containers immediately. No handles survive a step.
                text = value_preview(value, 1 if kind is str or kind is bytes else 0)
                if before.get(name) == (id(value), text[:80]):
                    continue
                values.append((name[:80], str.__getitem__(TYPE_NAME(kind), slice(64)), text[:80]))
            except Exception:
                continue
        if values:
            rows = self.rows.setdefault(frame, {})
            rows.pop(line, None)
            rows[line] = values
            if len(rows) > MAX_ROWS:
                del rows[next(iter(rows))]

    def snapshot(self, frame):
        result = []
        remaining = INLINE_BUDGET
        for line, values in reversed(self.rows.get(frame, {}).items()):
            row = {"line": line, "variables": [
                {"name": limit_wire_text(name, 160), "type": limit_wire_text(kind, 96),
                 "value": limit_wire_text(str(text), 256)}
                for name, kind, text in values
            ]}
            remaining -= len(json.dumps(row)) + 2
            if remaining < 0:
                break
            result.append(row)
        result.reverse()
        return result


class Debugger(bdb.Bdb):
    def __init__(self, source, commands, responses, breakpoints, tree):
        super().__init__()
        self.source = self.canonic(source)
        self.filename = source
        self.commands = commands
        self.responses = responses
        self.first_line = True
        self.breakpoints = breakpoints
        self.variables = Variables()
        self.inline = InlineHistory(tree)
        self.set_breakpoints(breakpoints)

    def set_breakpoints(self, breakpoints):
        self.clear_all_breaks()
        for line in breakpoints:
            self.set_break(self.source, line)

    def in_draft(self, frame):
        return frame is not None and self.canonic(frame.f_code.co_filename) == self.source

    def stop_here(self, frame):
        return self.in_draft(frame) and super().stop_here(frame)

    def dispatch_line(self, frame):
        if frame.f_code.co_filename == self.filename:
            self.inline.line(frame)
        return super().dispatch_line(frame)

    def dispatch_exception(self, frame, arg):
        self.inline.pending.pop(frame, None)
        return super().dispatch_exception(frame, arg)

    def dispatch_return(self, frame, arg):
        self.inline.pending.pop(frame, None)
        self.inline.rows.pop(frame, None)
        return super().dispatch_return(frame, arg)

    def frame_variables(self, frame):
        return {**self.variables.frame(frame), "inlineValues": self.inline.snapshot(frame)}

    def user_line(self, frame):
        at_breakpoint = self.get_break(self.source, frame.f_lineno)
        if self.first_line:
            self.first_line = False
            if self.breakpoints and not at_breakpoint:
                self.set_continue()
                return
            reason = "breakpoint" if at_breakpoint else "entry"
        else:
            reason = "breakpoint" if at_breakpoint else "step"

        stack = []
        caller = frame
        while caller is not None and len(stack) < 64:
            if self.in_draft(caller):
                stack.append((caller, caller.f_lineno))
            caller = caller.f_back
        self.pause(stack, reason)

    def pause_exception(self, error):
        # The traceback keeps the original frames and fault lines after unwinding.
        stack = []
        trace = error.__traceback__
        while trace is not None:
            if self.in_draft(trace.tb_frame):
                stack.append((trace.tb_frame, trace.tb_lineno))
            trace = trace.tb_next
        if stack:
            detail = "".join(traceback.format_exception_only(error)).strip()
            self.pause(stack[-64:][::-1], "exception", limit_wire_text(detail, 2048))

    def pause(self, stack, reason, exception=None):
        frame, location = stack[0]
        snapshot = {
            "status": "paused",
            "reason": reason,
            "line": location,
            "frames": [
                {"id": index, "name": limit_wire_text(caller.f_code.co_name, MAX_LABEL_TEXT), "line": line}
                for index, (caller, line) in enumerate(stack)
            ],
            **self.frame_variables(frame),
        }
        if exception is not None:
            snapshot["exception"] = exception
        self.respond(snapshot)
        for line in self.commands:
            request = json.loads(line)
            if "watch" in request:
                selected = stack[request["frame"]][0]
                self.respond([watch_value(selected, expr) for expr in request["watch"]])
                continue
            if "frame" in request:
                self.respond(self.frame_variables(stack[request["frame"]][0]))
                continue
            if "reference" in request:
                self.respond(self.variables.children(request["reference"]))
                continue
            self.variables.reset()
            if exception is not None:
                return
            self.set_breakpoints(request["breakpoints"])
            action = request["action"]
            if action == "stepInto":
                self.set_step()
            elif action == "stepOver":
                self.set_next(frame)
            elif action == "stepOut":
                self.set_return(frame)
            else:
                self.set_continue()
            return
        self.set_quit()

    def user_return(self, frame, _value):
        if not self.in_draft(frame):
            return
        caller = frame.f_back
        if self.in_draft(caller):
            self.set_next(caller)
        else:
            self.set_continue()

    def respond(self, result):
        sys.stdout.flush()
        sys.stderr.flush()
        self.responses.write(json.dumps(result) + "\n")


def main():
    commands, responses = redirect_program_streams()
    source = os.path.abspath("solution.py")
    try:
        with open(source, "rb") as file:
            tree = ast.parse(file.read(), "solution.py")
            program = compile(tree, "solution.py", "exec")
    except SyntaxError as error:
        responses.write(json.dumps({"compileError": "".join(traceback.format_exception_only(error))}) + "\n")
        return
    startup = commands.readline()
    if not startup:
        return
    options = json.loads(startup)
    if options.get("interactive"):
        stream = io.BufferedReader(ProgramInput(commands, responses))
        sys.stdin = sys.__stdin__ = io.TextIOWrapper(stream, encoding="utf-8")
    # The relative filename also keeps temporary workspace paths out of program tracebacks.
    debugger = Debugger("solution.py", commands, responses, options["breakpoints"], tree)
    del tree
    sys.argv = ["solution.py"]
    script = types.ModuleType("__main__")
    script.__file__ = source
    if os.path.exists("core.py"):
        script.__builtins__ = runpy.run_path("core.py")["core_builtins"]()
    sys.modules["__main__"] = script
    reason = "exited"
    try:
        # Resolve the debugger's streams, breakpoints and helpers in the draft directory first.
        os.chdir(options["cwd"])
        debugger.run(program, script.__dict__)
    except SystemExit as error:
        if error.code not in (None, 0):
            print(error.code, file=sys.stderr)
            debugger.pause_exception(error)
            reason = "exception"
    except BaseException as error:
        traceback.print_exception(type(error), error, error.__traceback__.tb_next.tb_next)
        debugger.pause_exception(error)
        reason = "exception"
    debugger.respond({"status": "finished", "reason": reason, "line": None, "frames": [], "variables": []})


if __name__ == "__main__":
    main()
