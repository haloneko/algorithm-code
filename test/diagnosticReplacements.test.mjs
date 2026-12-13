import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const [{ replaceDiagnosticMessage }] = await loadModules("/src/shared/editor/diagnosticReplacements.ts");
const localize = (language, message, code = "", name = "") =>
  replaceDiagnosticMessage(language, { message, code }, "zh-CN", name);

test("Diagnostic catalogs have matching keys and interpolation arguments", async () => {
  const signature = async locale => {
    const path = new URL(`../src/i18n/diagnostics/${locale}.json`, import.meta.url);
    const catalog = JSON.parse(await readFile(path, "utf8"));
    return Object.fromEntries(Object.entries(catalog).map(([key, value]) => {
      assert.ok(value.trim(), key);
      return [key, (value.match(/{{\w+}}/g) ?? []).sort()];
    }));
  };
  const english = await signature("en");
  for (const locale of ["zh-CN", "zh-Hant"]) assert.deepEqual(await signature(locale), english);
});

test("Clangd preserves source positions, notes, blank lines and fix annotations", () => {
  const cases = [
    ["Expected ';' at end of declaration (fix available)", "此处缺少分号。（有可用修复）"],
    ["Cannot initialize a variable of type 'int' with an lvalue of type 'const char[2]'", "无法用「const char[2]」初始化「int」。"],
    ["Array index 5 is past the end of the array (that has type 'int[3]')", "下标 5 超出数组「int[3]」的范围。"],
    ["Cannot assign to variable 'c' with const-qualified type 'const int'", "「c」的类型为「const int」，不能修改。"],
    ["No matching function for call to 'f'\r\n\r\nD:\\src\\a.cpp:1:5: note: candidate function not viable: requires 2 arguments, but 1 was provided",
      "找不到与「f」调用匹配的函数。\r\n\r\nD:\\src\\a.cpp:1:5: 说明: 函数需要 2 个参数，实际传入 1 个。"],
    ["Expected '}'\n\na.cpp:1:11: note: to match this '{'", "此处缺少「}」。\n\na.cpp:1:11: 说明: 与这里的「{」配对。"],
    ["No member named 'psuh' in 'std::vector<int>'; did you mean 'push'?", "「std::vector<int>」中没有成员「psuh」，你想写的是「push」吗？"],
  ];
  for (const [raw, expected] of cases) assert.equal(localize("cpp", raw), expected, raw);
});

test("GCC preserves warning flags, names, types and suggestions", () => {
  for (const [raw, expected] of [
    ["invalid conversion from 'const char*' to 'int' [-fpermissive]", "无法将「const char*」转换为「int」。 [-fpermissive]"],
    ["division by zero [-Wdiv-by-zero]", "除数为零。 [-Wdiv-by-zero]"],
    ["‘totla’ was not declared in this scope; did you mean ‘total’?", "未声明「totla」，你想写的是「total」吗？"],
    ["request for member 'push_back' in 'x', which is of non-class type 'int [3]'", "「x」的类型「int [3]」不是类，无法访问成员「push_back」。"],
    ["expected primary-expression before ';' token", "「;」前缺少表达式。"],
    ["too few arguments to function 'int f(int)'", "调用「int f(int)」时传入的参数太少。"],
  ]) assert.equal(localize("cpp", raw), expected, raw);
});

test("All enabled Ruff codes have translations, including operator and control-flow variants", () => {
  for (const [code, message, expected] of [
    ["F621", "", /目标变量过多/], ["F622", "", /星号/], ["F631", "", /assert/],
    ["F632", "Use `!=` to compare constant literals", /!=/], ["F634", "", /if/],
    ["F701", "", /break/], ["F702", "", /continue/], ["F704", "`await` statement outside of a function", /await.*异步/],
    ["F704", "`yield` statement outside of a function", /yield.*函数/], ["F706", "", /return/],
    ["F707", "", /except/], ["F821", "", /未定义名称「计数」/], ["F823", "", /局部变量「计数」/],
  ]) assert.match(localize("python", message || "diagnostic", code, "计数"), expected, code);
});

test("Ruff and CPython syntax errors preserve unexpected tokens and quoted parameters", () => {
  for (const [raw, expected] of [
    ["Expected `)`, found `]`", "此处需要「)」，实际为「]」。"],
    ["Expected an indented block after function definition", "定义后需要缩进的代码块。"],
    ["Expected an indented block after `if` statement", "if 后需要缩进的代码块。"],
    ["Expected `]`, found end of file", "文件末尾缺少「]」。"],
    ["duplicate argument 'value' in function definition", "参数名「value」重复。"],
    ["closing parenthesis ']' does not match opening parenthesis '('", "右括号「]」与左括号「(」不匹配。"],
    ["missing closing quote in string literal", "字符串缺少结束引号。"],
  ]) assert.equal(localize("python", raw, "invalid-syntax"), expected, raw);
});

test("Unrecognized lines are byte-for-byte preserved, including flags and typography", () => {
  const raw = "custom ‘message’ [-Wtest]\r\nfile.cpp:1:3: note: unknown (fix available)";
  assert.equal(localize("cpp", raw), raw);
  assert.equal(localize("python", "Expected unqualified-id"), "Expected unqualified-id");
});
