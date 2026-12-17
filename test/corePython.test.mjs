import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadModules } from "./loadModules.mjs";

const [{ pythonEntries, pythonSource, pythonImports }, { coreProgram }] = await loadModules(
  "/src/features/samples/core/python.ts", "/src/features/samples/core/index.ts",
);
const runner = fileURLToPath(new URL("../src-tauri/src/editor/python_core.py", import.meta.url));

const source = `from functools import cache
OFFSET = 2

@cache
def factorial(n):
    return 1 if n < 2 else n * factorial(n - 1)

class Solution:
    def __init__(self): pass
    @property
    def value(self): return OFFSET
    def helper(self, n): return factorial(n)
    def solve(self, grid: List[List[int]], n: int) -> List[int]:
        """Return the first row and a score."""
        # Keep the initial debug stop on the next line.
        def score(): return self.helper(n) + self.value
        print("trace")
        return [grid[0], score()]

Solution().solve(grid, n)
if __name__ == "__main__":
    raise RuntimeError("old example")
`;

test("Python entry detection keeps methods and free functions, excludes nested functions and tracks calls", () => {
  const entries = pythonEntries(source);
  assert.deepEqual(entries.map(({ owner, name, called }) => [owner, name, called]), [
    [undefined, "factorial", true], ["Solution", "helper", true], ["Solution", "solve", false],
  ]);
  const solve = entries[2];
  assert.deepEqual(solve.parameters, [{ name: "grid", type: "List[List[int]]" }, { name: "n", type: "int" }]);
  assert.equal(solve.line, 16);
  const generated = pythonSource(source, solve, "RESULT:");
  assert.equal(generated.split("\n")[solve.line - 1], source.split("\n")[solve.line - 1]);
  assert.equal(pythonEntries("def f(n): return f(n - 1) if n else 0")[0].called, false);
});

test("Core debug restart regenerates the current source while preserving its return marker", () => {
  const marker = "__RETURN_FIXED__";
  const original = "def solve(): return 1";
  const edited = "def solve(): return 2";
  const first = coreProgram("python", original, pythonEntries(original)[0], marker);
  const restarted = coreProgram("python", edited, pythonEntries(edited)[0], marker);
  assert.equal(first.marker, marker);
  assert.equal(restarted.marker, marker);
  assert.match(restarted.source, /return 2/);
  assert.doesNotMatch(restarted.source, /return 1/);
});

test("Call detection follows method receivers and keeps unrelated functions independent", () => {
  const entries = pythonEntries(`def helper(x): return x
class Solution:
    def helper(me, x): return x
    def solve(me, x): return me.helper(x)`);
  assert.deepEqual(entries.map(({ called }) => called), [false, true, false]);
});

const python = ["python3", "python"].find((command) =>
  spawnSync(command, ["-I", "--version"], { windowsHide: true }).status === 0);
const requiresPython = { skip: !python && "Requires a local Python interpreter" };

function run(source, name, args) {
  const entry = pythonEntries(source).find((item) => item.name === name);
  const cwd = mkdtempSync(join(tmpdir(), "core-python-"));
  const draft = join(cwd, "solution.py");
  const core = join(cwd, "core.py");
  const imports = join(cwd, "imports.json");
  try {
    copyFileSync(runner, core);
    writeFileSync(draft, pythonSource(source, entry, "RESULT:"));
    writeFileSync(imports, pythonImports);
    const result = spawnSync(python, ["-I", "-S", "-B", "-X", "utf8", core], {
      cwd, input: JSON.stringify(args), encoding: "utf8", timeout: 5000, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.replaceAll("\r\n", "\n");
  } finally {
    rmSync(draft, { force: true });
    rmSync(core, { force: true });
    rmSync(imports, { force: true });
    rmdirSync(cwd);
  }
}

test("Core samples only preload standard library modules", requiresPython, () => {
  const code = `import sys
def check():
    return [sys.flags.no_site, "SortedList" in __builtins__, "sortedcontainers" in sys.modules]`;
  assert.equal(run(code, "check", []), "\nRESULT:[1,false,false]");
});

test("Core imports work in type aliases, decorators, defaults and the entry body", requiresPython, () => {
  const code = `"""Sample module"""
from __future__ import annotations
Numbers = List[int]
class Solution:
    @cache
    def square(self, n): return n * n
    def solve(self, nums: Numbers, limit=inf):
        q = deque(nums)
        counts = Counter(q)
        groups = defaultdict(list)
        groups[0].append(q.popleft())
        heapify(nums)
        return [self.square(counts[1]), heappop(nums), groups[0], math.isinf(limit),
                bisect_left([1,2,3], 2), list(accumulate([1,2])), collections.Counter(q)[1]]
`;
  assert.equal(run(code, "solve", [[1, 3, 1], {}]), '\nRESULT:[4,1,[1],true,1,[1,3],1]');
});

test("User imports, definitions and built-in pow take precedence over implicit imports", requiresPython, () => {
  const code = `from math import ceil as floor
def Counter(value): return value + 1
class Solution:
    def solve(self):
        return [floor(1.4), Counter(5), pow(2, 10, 7), gcd(8, 12), "deque" in globals()]`;
  assert.equal(run(code, "solve", []), "\nRESULT:[2,6,2,4,false]");
});

test("Python core runs a clean sample, keeping imports, globals and stdout separate from its return", requiresPython, () => {
  assert.equal(run(source, "solve", [[[1, 2]], 3]), "trace\n\nRESULT:[[1,2],8]");
});

test("Class and static methods use no constructor and distinguish omitted defaults from null", requiresPython, () => {
  const code = `class Worker:
    def __init__(self, required): pass
    @classmethod
    def build(cls, name="X", *, limit: int = 2): return cls.__name__, name, limit
    @staticmethod
    def echo(value: str): return value`;
  const [build, echo] = pythonEntries(code);
  assert.deepEqual(build.parameters.map((p) => [p.name, p.optional]), [["name", true], ["limit", true]]);
  assert.deepEqual(echo.parameters.map((p) => p.name), ["value"]);
  assert.equal(run(code, "build", [{}, null]), '\nRESULT:["Worker","X",null]');
  const text = '测试 "quoted"\\\n__import__("sys").exit(1)';
  assert.equal(run(code, "echo", [text]), "\nRESULT:" + JSON.stringify(text));
});

test("Multi-line type hints retain source line numbers and positional-only arguments", requiresPython, () => {
  const code = `def first(values: List[
    str
], /, *, suffix: str = "!") -> Optional[
    str
]:
    return values[0] + suffix`;
  const entry = pythonEntries(code)[0];
  const generated = pythonSource(code, entry, "RESULT:");
  assert.equal(entry.line, 6);
  assert.equal(generated.split("\n")[5], "    return values[0] + suffix");
  assert.equal(run(code, "first", [["abc"], {}]), '\nRESULT:"abc!"');
});
