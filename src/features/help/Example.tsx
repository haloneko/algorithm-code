import { useMemo, useState } from "react";
import { t } from "../../i18n";
import { codeLanguageOptions, type CodeLanguage } from "../../shared/codeLanguages";
import { highlightCode } from "../../shared/editor/syntaxHighlighting";
import { useFileSession } from "../../shared/fileSession";
import { Icon } from "../../shared/Icon";
import { Select } from "../../shared/ui/Fields";
import type { SampleMode } from "../samples/SampleModes";

export const matrix = "[[0, 1, 0], [0, 0, 3], [0, 5, 0]]";

const examples = {
  core: {
    python: `class Solution:
    def add(self, a: int, b: int) -> int:
        return a + b`,
    cpp: `class Solution {
public:
    int add(int a, int b) {
        return a + b;
    }
};`,
  },
  acm: {
    python: `a, b = map(int, input().split())
print(a + b)`,
    cpp: `#include <iostream>

int main() {
    int a, b;
    std::cin >> a >> b;
    std::cout << a + b << '\\n';
}`,
  },
  graph: {
    python: `g = ${matrix}
n = len(g)
for u in range(n):
    for v in range(n):
        if g[u][v] != 0:
            print(u, v, g[u][v])`,
    cpp: `#include <iostream>
#include <vector>

int main() {
    std::vector<std::vector<int>> g = {
        {0, 1, 0}, {0, 0, 3}, {0, 5, 0}
    };
    const int n = static_cast<int>(g.size());
    for (int u = 0; u < n; ++u) {
        for (int v = 0; v < n; ++v) {
            if (g[u][v] == 0) continue;
            std::cout << u << ' ' << v << ' ' << g[u][v] << '\\n';
        }
    }
}`,
  },
} satisfies Record<SampleMode | "graph", Record<CodeLanguage, string>>;

export function Example({ kind }: { kind: keyof typeof examples }) {
  const file = useFileSession();
  const [language, setLanguage] = useState(file.language ?? codeLanguageOptions[0].value);
  const source = examples[kind][language];
  const parts = useMemo(() => highlightCode(source, language), [source, language]);

  return (
    <div className="help-example">
      <div className="help-example__toolbar">
        <Select className="ui-select--quiet" aria-label={t("helpLanguage")} options={codeLanguageOptions}
          value={language} onValueChange={setLanguage} />
        <button type="button" className="help-action" onClick={() => void file.newFile(language, source + "\n")}>
          <Icon name="plus" size={14} />{t("helpOpenExample")}
        </button>
      </div>
      <pre><code>{parts.map(({ from, to, className }) => (
        <span key={from} className={className}>{source.slice(from, to)}</span>
      ))}</code></pre>
    </div>
  );
}
