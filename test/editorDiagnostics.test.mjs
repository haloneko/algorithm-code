import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ codeDiagnostics, cppLintSource, pythonLintSource, setDiagnosticOptions }, { pythonDiagnostics },
  { codeLanguageExtensions }, { pythonBuiltins }, { changeLocale }, { cppDiagnostics }] = await loadModules(
  "/src/shared/editor/diagnostics.ts",
  "/src/shared/editor/analysis/python/diagnostics.ts",
  "/src/shared/editor/languageSupport.ts",
  "/src/features/samples/core/python.ts",
  "/src/i18n/index.ts",
  "/src/shared/editor/analysis/cpp/diagnostics.ts",
);

function editor(doc) {
  const extensions = [codeLanguageExtensions("python"), codeDiagnostics("python")];
  return { state: EditorState.create({ doc, extensions }) };
}

function item(line, start, end, code = "F821", message = "Undefined name `typo`") {
  return {
    code, message, severity: 1, source: "Python",
    range: { start: { line, character: start }, end: { line, character: end } },
  };
}

function bridge(t, check, expected = "python_diagnostics") {
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: (command, { source, locale }) => {
    assert.equal(command, expected);
    return check(source, locale);
  } } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
}

test("Python diagnostics use UTF-16 offsets and the current editor language", (t) => {
  changeLocale("zh-CN");
  t.after(() => changeLocale("en"));
  const line = 'print("😀", 错误名)';
  const { doc } = editor("# 中文\n" + line).state;
  const start = line.indexOf("错误名");
  const [error] = pythonDiagnostics(doc, [item(1, start, start + 3)], undefined, "zh-CN");
  assert.equal(doc.sliceString(error.from, error.to), "错误名");
  assert.equal(error.severity, "error");
  assert.match(error.message, /未定义.*错误名/);
  assert.match(error.source, /F821/);
});

test("Missing tokens mark visible characters at newlines and EOF", () => {
  const { doc } = editor("if True\n    pass").state;
  const colon = item(0, 7, 7, "invalid-syntax", "Expected `:`, found newline");
  colon.range.end = { line: 1, character: 0 };
  const [error] = pythonDiagnostics(doc, [colon], undefined, "en");
  assert.match(error.message, /colon/);
  assert.equal(doc.sliceString(error.from, error.to), "e");
  const eof = editor("x = (\n\n").state.doc;
  const [missing] = pythonDiagnostics(eof, [item(2, 0, 0, "invalid-syntax", "unexpected EOF while parsing")]);
  assert.equal(eof.sliceString(missing.from, missing.to), "(");
});

test("Core, ACM and ordinary drafts share a check but filter only implicit names in Core", async (t) => {
  const view = editor("deque(List, typo)");
  const lint = pythonLintSource();
  const calls = [];
  bridge(t, (source) => {
    calls.push(source);
    return [item(0, 0, 5), item(0, 6, 10), item(0, 12, 16)];
  });
  assert.equal((await lint(view)).length, 3);
  view.state = view.state.update({ effects: setDiagnosticOptions.of({ environment: { pythonBuiltins, cppPrefix: "" } }) }).state;
  const diagnostics = await lint(view);
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /typo/);
  view.state = view.state.update({ effects: setDiagnosticOptions.of({}) }).state;
  assert.equal((await lint(view)).length, 3);
  assert.deepEqual(calls, ["deque(List, typo)"]);
});

test("Slow replies cannot overwrite edits or queue obsolete intermediate drafts", async (t) => {
  const calls = [];
  let finish;
  bridge(t, (source) => {
    calls.push(source);
    if (source === "typo") return new Promise((resolve) => { finish = resolve; });
    return [];
  });
  const view = editor("typo");
  const lint = pythonLintSource();
  const first = lint(view);
  view.state = editor("pri").state;
  const obsolete = lint(view);
  view.state = editor("print(42)").state;
  const latest = lint(view);
  finish([item(0, 0, 4)]);
  assert.deepEqual(await Promise.all([first, obsolete, latest]), [[], [], []]);
  assert.deepEqual(calls, ["typo", "print(42)"]);
});

test("Implicit core names do not use up the visible diagnostics budget", () => {
  const { doc } = editor("deque()\n".repeat(64) + "typo()").state;
  const items = Array.from({ length: 64 }, (_, line) => item(line, 0, 5));
  items.push(item(64, 0, 4));
  assert.equal(pythonDiagnostics(doc, items).length, 64);
  const visible = pythonDiagnostics(doc, items, pythonBuiltins);
  assert.equal(visible.length, 1);
  assert.match(visible[0].message, /typo/);
});

test("Unavailable services fall back to syntax checks while a clean server result stays clean", async (t) => {
  const view = editor("def invalid(\n");
  const fallback = await pythonLintSource()(view);
  assert.ok(fallback.length > 0);
  assert.equal(fallback[0].severity, "error");
  bridge(t, () => []);
  assert.deepEqual(await pythonLintSource()(view), []);
});

test("C++ uses unsaved text and maps core headers back to the original line", async (t) => {
  const text = "int solve(){return typo;}";
  const view = { state: EditorState.create({ doc: text, extensions: codeDiagnostics("cpp") }) };
  const lint = cppLintSource();
  const calls = [];
  bridge(t, (source) => {
    calls.push(source);
    const row = source === text ? 0 : 2;
    return [{ ...item(row, 19, 23, "undeclared_var_use", "Use of undeclared identifier 'typo'"), source: "clangd" }];
  }, "cpp_diagnostics");
  const first = await lint(view);
  const cppPrefix = "#include <vector>\nusing namespace std;\n";
  view.state = view.state.update({ effects: setDiagnosticOptions.of({ environment: { pythonBuiltins, cppPrefix } }) }).state;
  const second = await lint(view);
  assert.deepEqual(calls, [text, cppPrefix + text]);
  assert.deepEqual(first, second);
  assert.equal(view.state.sliceDoc(first[0].from, first[0].to), "typo");
  assert.match(first[0].message, /typo/);
});

test("C++ compiler suggestions and severity survive localization", async (t) => {
  const view = { state: EditorState.create({ doc: "return totla;", extensions: codeDiagnostics("cpp") }) };
  view.state = view.state.update({ effects: setDiagnosticOptions.of({ locale: "en" }) }).state;
  bridge(t, () => [
    { ...item(0, 7, 12, "", "'totla' was not declared in this scope; did you mean 'total'?"), source: "g++" },
    { ...item(0, 0, 6, "", "Warning"), source: "g++", severity: 2 },
  ], "cpp_diagnostics");
  const [error, warning] = await cppLintSource()(view);
  assert.match(error.message, /totla.*total/);
  assert.equal(error.source, "g++");
  assert.equal(warning.severity, "warning");
});

for (const [language, source, raw, translated] of [
  ["python", "typo", "Undefined name `typo`", "未定义名称「typo」。"],
  ["cpp", "typo;", "Use of undeclared identifier 'typo'", "未声明标识符「typo」。"],
]) {
  test(`${language} switches diagnostic language without rechecking the document`, async (t) => {
    changeLocale("zh-CN");
    t.after(() => changeLocale("en"));
    const view = { state: EditorState.create({ doc: source, extensions: codeDiagnostics(language) }) };
    const lint = language === "python" ? pythonLintSource() : cppLintSource();
    let calls = 0;
    bridge(t, () => {
      calls++;
      return [item(0, 0, 4, language === "python" ? "F821" : "undeclared_var_use", raw),
        item(0, 0, 4, "unknown", "Untranslated diagnostic")];
    }, language + "_diagnostics");
    const original = await lint(view);
    assert.equal(original[0].message, raw);
    view.state = view.state.update({ effects: setDiagnosticOptions.of({ locale: "zh-CN" }) }).state;
    const localized = await lint(view);
    assert.deepEqual(localized, [{ ...original[0], message: translated }, original[1]]);
    view.state = view.state.update({ effects: setDiagnosticOptions.of({}) }).state;
    assert.deepEqual(await lint(view), original);
    assert.equal(calls, 1);
  });
}

test("C++ still marks syntax errors without native tools", async () => {
  const view = { state: EditorState.create({
    doc: "int main() { int x = ; }", extensions: [codeLanguageExtensions("cpp"), codeDiagnostics("cpp")],
  }) };
  const problems = await cppLintSource()(view);
  assert.equal(problems[0].severity, "error");
});

test("Clang localizes unknown types and missing unqualified IDs only in localized mode", (t) => {
  t.after(() => changeLocale("en"));
  changeLocale("zh-CN");
  const { doc } = editor("adsad;").state;
  const raw = ["Unknown type name 'adsad'", "Expected unqualified-id", "Unknown type name 'innt'; did you mean 'int'?"];
  const items = raw.map(message => ({ ...item(0, 0, 5, "", message), source: "clang" }));
  assert.deepEqual(cppDiagnostics(doc, items, "", "zh-CN").map(d => d.message), [
    "未知类型名「adsad」。", "此处需要一个非限定标识符。", "未知类型名「innt」，你想写的是「int」吗？",
  ]);
  assert.deepEqual(cppDiagnostics(doc, items, "").map(d => d.message), raw);
});

test("Built-in replacements preserve captures, extra notes and unmatched messages", (t) => {
  t.after(() => changeLocale("en"));
  changeLocale("zh-Hant");
  const { doc } = editor("x").state;
  const raw = "Use of undeclared identifier 'totla'; did you mean 'total'?\n候選位置";
  const messages = [raw, "Expected an expression", "No member named 'push' in 'Set'", "Expected ']'"];
  const items = messages.map(message => item(0, 0, 1, "", message));
  assert.deepEqual(cppDiagnostics(doc, items, "").map(d => d.message), messages);
  assert.deepEqual(cppDiagnostics(doc, items, "", "zh-Hant").map(d => d.message), [
    "未宣告「totla」，你想寫的是「total」嗎？\n候選位置", messages[1], "「Set」中沒有名為「push」的成員。", "此處缺少「]」。",
  ]);
  assert.equal(pythonDiagnostics(doc, [items[1]], undefined, "zh-Hant")[0].message, "此處缺少運算式。");
});

test("Full-width punctuation and spaces keep their own source range with C++ prefix lines", () => {
  const { doc } = editor("int　a，b;").state;
  const items = [
    { ...item(1, 3, 4, "", "Treating Unicode character as whitespace"), source: "clang" },
    { ...item(1, 5, 6, "", "stray '\\357' in program"), source: "g++" },
  ];
  const prefix = "#include <vector>\n";
  const [space, comma] = cppDiagnostics(doc, items, prefix, "zh-CN");
  assert.equal(doc.sliceString(space.from, space.to), "　");
  assert.match(space.message, /全角空格/);
  assert.equal(doc.sliceString(comma.from, comma.to), "，");
  assert.equal(comma.message, "请将「，」换成半角符号「,」。");
  assert.equal(cppDiagnostics(doc, items, prefix, "zh-Hant")[1].message, "請將「，」換成半形符號「,」。");
  assert.deepEqual(cppDiagnostics(doc, items, prefix).map(d => d.message), items.map(d => d.message));
});

test("Inferred Python lists accept mixed values without hiding other Pyright errors", async (t) => {
  const lines = [
    "a = [1, 2, 3]", "", 'a.append("hello")', 'a.insert("bad", "hello")',
    'a.append(f("bad"))', 'f("bad")', "b: list[int] = [1]", 'b.append("hello")',
    "c: list[int]", "c = [1]", 'c.append("hello")', "d = a", 'd.append("hello")',
    "a.aa()", "a.append()",
  ];
  const view = editor(lines.join("\n"));
  function error(line, value, code = "reportArgumentType") {
    const start = lines[line].indexOf(value);
    return { ...item(line, start, start + value.length, code, "类型错误"), source: "Pyright" };
  }
  bridge(t, () => [
    error(2, '"hello"'), error(3, '"bad"'), error(3, '"hello"'), error(4, '"bad"'), error(5, '"bad"'),
    error(7, '"hello"'), error(10, '"hello"'), error(12, '"hello"'),
    error(13, "aa", "reportAttributeAccessIssue"), error(14, "append", "reportCallIssue"),
  ]);
  const results = await pythonLintSource()(view);
  assert.deepEqual(results.map(d => view.state.doc.lineAt(d.from).number - 1), [3, 4, 5, 7, 10, 13, 14]);
  assert.equal(view.state.sliceDoc(results[0].from, results[0].to), '"bad"');
});

test("Pyright accepts filling None placeholders in loops but keeps invalid indices and explicit types", async t => {
  const lines = [
    "def solve():", "    n=int(input())", "    nums=[None]*n", "    for _ in range(n):",
    "        curr,l,r=input().split()", "        l=int(l)-1;r=int(r)-1", "        nums[_]=(curr,l,r)",
    '        nums["a"]=2', "    fixed: list[None] = [None]*n", "    for i in range(n):",
    "        fixed[i]=1", "    nums = other", "    nums[0]=1",
    "    a = [None for i in range(n)]", "    a[0]=1", "    b = n * [None]", "    b[0]=1",
  ];
  const view = editor(lines.join("\n"));
  function errors(line, key = false) {
    const start = lines[line].search(/\S/);
    const end = lines[line].indexOf("]") + 1;
    return [
      item(line, start, end, "reportCallIssue", "“__setitem__”的重载与提供的参数不匹配"),
      item(line, start, end, "reportArgumentType", key
        ? 'Argument cannot be assigned to parameter "key" in function "__setitem__"'
        : line === 6 ? "无法将“tuple[str, int, int]”类型的参数分配给函数“__setitem__”中类型为“None”的参数“value”"
        : 'Argument cannot be assigned to parameter "value" of type "None" in function "__setitem__"'),
    ].map(error => ({ ...error, source: "Pyright" }));
  }
  bridge(t, () => [...errors(6), ...errors(7, true), ...errors(10), ...errors(12), ...errors(14), ...errors(16).reverse()]);
  const results = await pythonLintSource()(view);
  assert.deepEqual(results.map(d => view.state.doc.lineAt(d.from).number - 1), [7, 7, 10, 10, 12, 12]);
});

test("Pyright switches language on an unchanged document and preserves multiline details", async (t) => {
  const view = editor("solve()");
  const lint = pythonLintSource();
  const calls = [];
  const messages = {
    en: 'Argument missing for parameter "n"',
    "zh-CN": '参数 "n" 缺少参数',
    "zh-Hant": '參數 "n" 遺漏引數',
  };
  bridge(t, (_, locale) => {
    calls.push(locale);
    return [{ ...item(0, 0, 5, "reportCallIssue", messages[locale] + "\n  solve(n: int)"), source: "Pyright" }];
  });
  for (const [locale, expected] of [
    [undefined, messages.en], ["zh-CN", '调用时未传入必需的参数 "n"。'],
    ["zh-Hant", '呼叫時未傳入必要的引數 "n"。'], [undefined, messages.en],
  ]) {
    view.state = view.state.update({ effects: setDiagnosticOptions.of({ locale }) }).state;
    assert.equal((await lint(view))[0].message, expected + "\n  solve(n: int)");
    await lint(view);
  }
  assert.deepEqual(calls, ["en", "zh-CN", "zh-Hant", "en"]);
});

test("Pyright reports a missing attribute once and keeps core-mode names implicit", async (t) => {
  const view = editor("a=[]\na.aa()\ndeque()");
  const raw = 'Cannot access attribute "aa" for class "list[Unknown]"\n\u00a0\u00a0Attribute "aa" is unknown';
  bridge(t, () => [
    { ...item(1, 2, 4, "reportAttributeAccessIssue", raw), source: "Pyright" },
    item(2, 0, 5, "reportUndefinedVariable", '"deque" is not defined'),
  ]);
  const lint = pythonLintSource();
  const original = await lint(view);
  assert.equal(original.length, 2);
  assert.equal(original[0].message, raw);
  view.state = view.state.update({ effects: setDiagnosticOptions.of({
    locale: "zh-CN", environment: { pythonBuiltins, cppPrefix: "" },
  }) }).state;
  const errors = await lint(view);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, "「list[Unknown]」类型没有「aa」属性。");
  assert.match(errors[0].source, /Pyright/);
});

test("Python reports only the missing list method and localizes it without rerunning Python", async (t) => {
  const view = editor("a=[]\na.append(123)\na.aa()");
  let calls = 0;
  bridge(t, () => { calls++; return []; });
  const lint = pythonLintSource();
  const errors = await lint(view);
  assert.equal(errors.length, 1);
  assert.equal(view.state.sliceDoc(errors[0].from, errors[0].to), "aa");
  assert.equal(errors[0].message, "'list' object has no attribute 'aa'");
  assert.equal(errors[0].severity, "error");
  view.state = view.state.update({ effects: setDiagnosticOptions.of({ locale: "zh-CN" }) }).state;
  assert.equal((await lint(view))[0].message, "「list」类型没有「aa」方法。");
  assert.equal(calls, 1);
});

test("Missing builtin methods are checked without native tools, including nested calls and aliases", async () => {
  const view = editor(`def solve():
    数据 = []
    b = 数据
    print("😀", b.pus())
    d = {}
    d.append(1)
    {1}.push(2)
    (1, 2).pop()
    "abc".bad()`);
  const errors = await pythonLintSource()(view);
  assert.deepEqual(errors.map(d => view.state.sliceDoc(d.from, d.to)), ["pus", "append", "push", "pop", "bad"]);
});

test("Python checks indexed methods only when the element type is known", async () => {
  const view = editor(`a = [[], {}]
a[0].append(1)
a[1].get(2)
a[0].keys()
a[-1].append(1)
a[i].keys()
a[0] = {}
a[0].keys()
a[i] = unknown
a[1].append(1)`);
  const errors = await pythonLintSource()(view);
  assert.deepEqual(errors.map(d => d.message), [
    "'list' object has no attribute 'keys'", "'dict' object has no attribute 'append'",
  ]);
});

test("Python diagnostics use propagated keys and discard uncertain positions", async () => {
  const view = editor(`a=[[],()]
i=2-1
a[i].append(0)
a.insert(i,{})
a[i].get('key')
a[i].append(0)
b=a.pop(i)
b.get('key')
a[i].count(1)
i=int(input())
a[i].nope()
modify(a)
a[0].nope()`);
  const errors = await pythonLintSource()(view);
  assert.deepEqual(errors.map(d => d.message), [
    "'tuple' object has no attribute 'append'", "'dict' object has no attribute 'append'",
  ]);
});

test("Python skips valid methods, dynamic types, shadowed names and uncertain control flow", async (t) => {
  bridge(t, () => []);
  const view = editor(`a = []
a.append(1)
a.__len__()
a = Custom()
a.aa()
{}.fromkeys([])
{1}.isdisjoint({2})
"abc".isalpha()
xs = []
def f(xs):
    xs.aa()
b = []
if flag:
    b = Custom()
b.aa()
c = []
[c.aa() for c in objects]
any(c.aa() for c in objects)
c.aa`);
  assert.deepEqual(await pythonLintSource()(view), []);
});
