import assert from "node:assert/strict";
import { test } from "node:test";
import { highlightCode } from "../src/shared/editor/syntaxHighlighting.ts";

async function checkColors(language, source, expected) {
  const parts = await highlightCode(source, language);
  for (const [text, color] of Object.entries(expected)) {
    const tokens = parts.filter(({ from, to }) => source.slice(from, to) === text);
    assert.ok(tokens.length, `Missing token: ${text}`);
    for (const { className } of tokens) {
      assert.ok(className?.split(" ").includes(`code-syntax-${color}`), `${text} has class ${className}`);
    }
  }
}

test("C++ distinguishes methods, fields, template calls and statement labels", async () => {
  await checkColors("cpp", `
    #include <algorithm>
    struct Score {
      int value;
      [[nodiscard]] bool valid() const { return this->value > 0; }
      void reset();
    };
    void Score::reset() {
      retry: if (!valid()) this->value = std::max<int>(1, this->value);
    }
  `, {
    "#include": "meta", struct: "keyword", int: "type", nodiscard: "label", const: "modifier",
    value: "property", valid: "function", reset: "function", retry: "label", if: "control",
    std: "namespace", max: "function",
  });
});

test("Python distinguishes decorators, classes, nested type hints and formatted values", async () => {
  await checkColors("python", `
class Report(Base):
    @cache
    def render(self, rows: dict[str, list[int]] | None):
        return f"sum: {self.total(rows):03d}"
  `, {
    Report: "class", Base: "class", cache: "label", render: "function", int: "type-hint",
    None: "constant", return: "control", total: "function", ":03d": "escape",
  });
});
