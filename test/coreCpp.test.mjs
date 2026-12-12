import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const [{ cppEntries, cppSource, cppInput }] = await loadModules("/src/features/samples/core/cpp.ts");

test("C++ candidates exclude declarations, private members and main, and distinguish self-recursion", () => {
  const entries = cppEntries(`int add(int a, int b);
class Solution {
  int hidden() { return 0; }
public:
  Solution() {}
  int solve(int x) {
    // Ignore this comment for the initial breakpoint.
    return x ? solve(x - 1) : this->helper();
  }
  int helper(void) const { return add(1, 2); }
protected:
  void onChange() {}
};
struct Other { static int run() { return 1; } };
int add(int a, int b) { return a + b; }
int main() { return Solution().solve(2) + Other::run(); }`);
  assert.deepEqual(entries.map(({ owner, name, called }) => [owner, name, called]), [
    ["Solution", "solve", false], ["Solution", "helper", true], ["Other", "run", false], [undefined, "add", true],
  ]);
  assert.equal(entries[0].line, 8);
  assert.deepEqual(entries[1].parameters, []);
});

test("C++ core arguments preserve nested vectors, 64-bit integers and UTF-8 string lengths", () => {
  const source = `class Solution {
public:
    bool match(const std::vector<std::vector<int>>& grid, string word, long long n, bool ok) {
        return ok;
    }
};`;
  const [entry] = cppEntries(source);
  assert.deepEqual(entry.parameters.map(({ name }) => name), ["grid", "word", "n", "ok"]);
  assert.equal(cppInput(entry, [[[1, 2], []], "文\n", 9007199254740993n, true]),
    "2\n2\n1\n2\n0\n4\n文\n\n9007199254740993\n1\n");
  const draft = cppSource(source, entry, "RESULT");
  assert.ok(draft.includes('#line 1 "solution.cpp"\n' + source));
  assert.ok(draft.includes("Solution().match(arg0, arg1, arg2, arg3)"));
  assert.ok(!draft.includes("9007199254740993"));
});

test("C++ rejects out-of-range integers and invalid values before compiling", () => {
  const [entry] = cppEntries("void f(vector<int>& a, char b, unsigned long long x) {}");
  assert.throws(() => cppInput(entry, [[1, 2.5], "q", 0]), { name: "TypeError", message: "a" });
  assert.throws(() => cppInput(entry, [[2 ** 31], "q", 0]), TypeError);
  assert.throws(() => cppInput(entry, [[], "ab", 0]), { name: "TypeError", message: "b" });
  assert.throws(() => cppInput(entry, [[], "q", -1]), { name: "TypeError", message: "x" });
  assert.throws(() => cppInput(entry, [[], "q", 1n << 64n]), TypeError);
  const [unsupported] = cppEntries("int walk(TreeNode* root) { return 1; }");
  assert.throws(() => cppInput(unsupported, [null]), RangeError);
});

const compiler = ["g++", "clang++"].find((command) =>
  spawnSync(command, ["--version"], { windowsHide: true }).status === 0);

test("One compiled C++ draft accepts multiple samples and keeps traces separate from returns",
  { skip: !compiler && "Requires a local C++ compiler" }, () => {
    const source = `class Solution {
public:
    vector<vector<string>> solve(vector<vector<string>>& m, string s, char c, bool enabled = true, long long n = (1LL << 53) + 1) {
        cout << "trace";
        if (enabled && n == 9007199254740993LL) m.push_back({s, string(1, c)});
        return m;
    }
};
int main() { return 1; }`;
    const [entry] = cppEntries(source);
    const cwd = mkdtempSync(join(tmpdir(), "core-cpp-"));
    const binary = join(cwd, "solution.exe");
    const options = { cwd, encoding: "utf8", timeout: 15000, windowsHide: true };
    try {
      const build = spawnSync(compiler, ["-std=gnu++17", "-x", "c++", "-", "-o", "solution.exe"],
        { ...options, input: cppSource(source, entry, "RESULT:") });
      assert.equal(build.status, 0, build.stderr);
      function run(args) {
        const result = spawnSync(binary, [], { ...options, input: cppInput(entry, args) });
        assert.equal(result.status, 0, result.stderr);
        const [log, value] = result.stdout.split("RESULT:");
        assert.equal(log.trim(), "trace");
        return JSON.parse(value);
      }
      const s = '多行\n"quoted"\\';
      assert.deepEqual(run([[["", "a"]], s, "b", true, 9007199254740993n]), [["", "a"], [s, "b"]]);
      assert.deepEqual(run([[], "", "x", false, undefined]), []);
      assert.deepEqual(run([[], "", "x", undefined, undefined]), [["", "x"]]);
    } finally {
      rmSync(binary, { force: true });
      rmdirSync(cwd);
    }
  });
