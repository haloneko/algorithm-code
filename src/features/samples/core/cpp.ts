import { cppLanguage } from "@codemirror/lang-cpp";
import { Text } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import type { CoreEntry, CoreParameter } from "./entry";
import runner from "./cppRunner.cpp?raw";

function isPublic(source: string, fn: SyntaxNode) {
  for (let node = fn.prevSibling; node; node = node.prevSibling) {
    const access = node.getChild("Access");
    if (access) return source.slice(access.from, access.to) === "public";
  }
  return fn.parent?.parent?.name === "StructSpecifier";
}

function parameter(source: string, node: SyntaxNode, index: number): CoreParameter {
  const id = node.getChild("ReferenceDeclarator")?.getChild("Identifier")
    ?? node.getChild("PointerDeclarator")?.getChild("Identifier") ?? node.getChild("Identifier");
  const type = source.slice(node.from, id?.from ?? node.to).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ").trim();
  const name = id ? source.slice(id.from, id.to) : `arg${index + 1}`;
  return { name, type, ...(node.name === "OptionalParameterDeclaration" && { optional: true }) };
}

export function cppEntries(source: string): CoreEntry[] {
  const doc = Text.of(source.split("\n"));
  const entries: CoreEntry[] = [];
  const called = new Set<string>();
  const text = (node?: SyntaxNode | null) => node && source.slice(node.from, node.to);

  cppLanguage.parser.parse(source).iterate({
    enter(ref) {
      if (ref.name !== "FunctionDefinition") return;
      const fn = ref.node;
      const declarator = fn.getChild("FunctionDeclarator")
        ?? fn.getChild("ReferenceDeclarator")?.getChild("FunctionDeclarator");
      const name = text(declarator?.getChild("Identifier") ?? declarator?.getChild("FieldIdentifier"));
      const body = fn.getChild("CompoundStatement");
      const list = declarator?.getChild("ParameterList");
      if (!name || !body || !list || name === "main") return false;

      // A private helper can call a public function even though it isn't an entry itself.
      body.cursor().iterate((node) => {
        if (node.name !== "CallExpression") return;
        const callee = node.node.firstChild;
        if (callee?.name === "ScopedIdentifier" && text(callee.firstChild) === "std") return;
        const target = text(callee?.name === "Identifier" ? callee : callee?.lastChild);
        if (target && target !== name) called.add(target);
      });

      let owner: string | undefined;
      if (fn.parent?.name === "FieldDeclarationList") {
        const cls = fn.parent.parent;
        const className = text(cls?.getChild("TypeIdentifier"));
        if (cls?.parent?.name !== "Program" || !className || name === className || !isPublic(source, fn)) return false;
        owner = className;
      } else if (fn.parent?.name !== "Program") return false;

      const parameters: CoreParameter[] = [];
      for (let item = list.firstChild; item; item = item.nextSibling) {
        if (!item.name.endsWith("ParameterDeclaration") || text(item) === "void") continue;
        parameters.push(parameter(source, item, parameters.length));
      }
      let first = body.firstChild?.nextSibling;
      while (first?.name.endsWith("Comment")) first = first.nextSibling;
      entries.push({ name, owner, parameters, line: doc.lineAt(first?.from ?? body.from).number, called: false });
      return false;
    },
  });
  for (const entry of entries) entry.called = called.has(entry.name);
  return entries;
}

function valueType({ type = "" }: CoreParameter) {
  return type.replace(/\b(?:const|volatile)\b|&|std\s*::\s*/g, "")
    .replace(/\s*([<>])\s*/g, "$1").trim().replace(/\s+/g, " ");
}

const encoder = new TextEncoder();

function integerWidth(type: string) {
  const base = type.replace(/^(?:signed|unsigned) /, "");
  if (/^(short( int)?|u?int16_t)$/.test(base)) return 16;
  if (/^(int|signed|unsigned|u?int32_t)$/.test(base)) return 32;
  if (/^(long( long)?( int)?|u?int64_t|size_t)$/.test(base)) return 64;
}

// Strings and vectors are length-prefixed, so even newlines and empty values round-trip.
export function cppInput(entry: CoreEntry, values: unknown[]) {
  const tokens: string[] = [];
  function encode(type: string, value: unknown, name: string) {
    const element = /^vector<(.+)>$/.exec(type)?.[1];
    if (element) {
      if (!Array.isArray(value)) throw new TypeError(name);
      tokens.push(String(value.length));
      for (const item of value) encode(element, item, name);
      return;
    }
    if (type === "string" || type === "char") {
      if (typeof value !== "string") throw new TypeError(name);
      const length = encoder.encode(value).length;
      if (type === "char" && length !== 1) throw new TypeError(name);
      tokens.push(String(length), value);
      return;
    }
    if (type === "bool") {
      if (typeof value !== "boolean") throw new TypeError(name);
      tokens.push(value ? "1" : "0");
      return;
    }
    if (/^(?:float|double|long double)$/.test(type)) {
      if (!Number.isFinite(value)) throw new TypeError(name);
    } else {
      const width = integerWidth(type);
      if (!width) throw new RangeError(name);
      if (typeof value !== "bigint" && !(typeof value === "number" && Number.isSafeInteger(value))) throw new TypeError(name);
      const truncate = /^(?:u|size_t)/.test(type) ? BigInt.asUintN : BigInt.asIntN;
      const n = BigInt(value);
      if (truncate(width, n) !== n) throw new TypeError(name);
    }
    tokens.push(String(value));
  }
  // Leave trailing defaults to the compiler, even when they are expressions.
  let count = entry.parameters.length;
  while (entry.parameters[count - 1]?.optional && values[count - 1] === undefined) count--;
  if (entry.parameters.at(-1)?.optional) tokens.push(String(count));
  entry.parameters.slice(0, count).forEach((param, index) => encode(valueType(param), values[index], param.name));
  return tokens.join("\n") + "\n";
}

export function cppSource(source: string, entry: CoreEntry, marker: string) {
  const target = entry.owner ? `${entry.owner}().${entry.name}` : `::${entry.name}`;
  const args: string[] = [];
  const values: string[] = [];
  const call = () => `core_runner::run([&]() { return ${target}(${values.join(", ")}); }, ${JSON.stringify(marker)});`;
  if (entry.parameters.at(-1)?.optional) args.push("    int count; core_runner::read(count);");
  for (const [i, param] of entry.parameters.entries()) {
    if (param.optional) args.push(`    if (std::cin && count == ${i}) { ${call()} return 0; }`);
    args.push(`    ${valueType(param)} arg${i}; core_runner::read(arg${i});`);
    values.push(param.type?.includes("&&") ? `std::move(arg${i})` : `arg${i}`);
  }
  return `#line 1 "core-runner.cpp"
${runner}
#define main core_runner_user_main
#line 1 "solution.cpp"
${source}
#line 1 "core-runner.cpp"
#undef main
#undef int
int main() {
    core_runner::setup();
${args.join("\n")}
    if (!std::cin) return 1;
    ${call()}
}
`;
}
