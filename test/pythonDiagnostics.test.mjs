import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const python = ["python3", "python"].find((command) =>
  spawnSync(command, ["-I", "--version"], { windowsHide: true }).status === 0);
const requiresPython = { skip: !python && "Requires a local Python interpreter" };
const checker = readFileSync(new URL("../src-tauri/src/editor/python_diagnostics.py", import.meta.url), "utf8");

function check(...drafts) {
  const program = checker + "\nimport json, sys\nprint(json.dumps([diagnostics(s) for s in json.load(sys.stdin)]))";
  const result = spawnSync(python, ["-I", "-S", "-B", "-u", "-X", "utf8", "-c", program], {
    input: JSON.stringify(drafts), encoding: "utf8", timeout: 5000, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("Python fallback reports syntax and control-flow errors on visible characters", requiresPython, () => {
  const drafts = ["if True\n    pass", "if True:\n\n", "def f():\npass", "return 123", "break", "x = ("];
  check(...drafts).forEach((errors, index) => {
    assert.equal(errors.length, 1, drafts[index]);
    const [{ code, message, severity, range: { start, end } }] = errors;
    assert.equal(code, "invalid-syntax");
    assert.equal(severity, 1);
    assert.ok(message);
    assert.equal(start.line, end.line);
    const line = drafts[index].split("\n")[start.line];
    assert.ok(line.slice(start.character, end.character).trim(), drafts[index]);
    assert.ok(end.character <= line.length);
  });
});

test("Python fallback returns UTF-16 ranges and clears old errors on the next draft", requiresPython, () => {
  const line = "print('😀', 变量, 错误名)";
  const [errors, fixed] = check("变量 = 1\r\n" + line, "变量 = 错误名 = 1\n" + line);
  assert.deepEqual(errors, [{
    source: "Python", severity: 1, code: "F821", message: "Undefined name `错误名`",
    range: {
      start: { line: 1, character: line.indexOf("错误名") },
      end: { line: 1, character: line.indexOf(")") },
    },
  }]);
  assert.deepEqual(fixed, []);
});

test("Python syntax offsets include surrogate pairs before an error", requiresPython, () => {
  const line = "print('😀'); 结果 =";
  const [[error]] = check(line);
  assert.equal(error.code, "invalid-syntax");
  assert.deepEqual(error.range, {
    start: { line: 0, character: line.length - 1 },
    end: { line: 0, character: line.length },
  });
});

test("Python fallback respects imports, closures, recursion, comprehensions and class namespaces", requiresPython, () => {
  const draft = `
from collections import deque as Queue
class Solution:
    cap = 2
    size = cap + 1
    def solve(self, graph):
        visited = set()
        def dfs(i):
            visited.add(i)
            for j in graph[i]:
                if j not in visited:
                    dfs(j)
        dfs(0)
        return Queue((x + offset for x in visited if x < self.size))
offset = 1
`;
  const [valid, invalid, star] = check(draft, draft + "print(visited, cap)", "from math import *\nprint(sqrt(9))");
  assert.deepEqual(valid, []);
  assert.deepEqual(invalid.map(({ message }) => message), ["Undefined name `visited`", "Undefined name `cap`"]);
  assert.deepEqual(star, []);
});

test("A global declared later is valid inside a function but not at an earlier module read", requiresPython, () => {
  const [early, deferred, explicit] = check(
    "print(b)\nb = 5",
    "def solve(): return b\nb = 5\nprint(solve())",
    "def init():\n    global b\n    b = 5\ninit()\nprint(b)",
  );
  assert.equal(early[0].code, "F821");
  assert.deepEqual(deferred, []);
  assert.deepEqual(explicit, []);
});

test("Python fallback does not import or run drafts and bounds repeated diagnostics", requiresPython, () => {
  const [safe, site, many] = check(
    "import nonexistent_diagnostic_test_module\nraise RuntimeError('must never execute')",
    "if not __file__: exit()",
    "pritn(1)\n".repeat(600),
  );
  assert.deepEqual(safe, []);
  assert.deepEqual(site, []);
  assert.equal(many.length, 512);
});
