import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }, { variableAt }, { canRenameVariable, renameTransaction }] = await loadModules(
  "/src/shared/editor/languageSupport.ts",
  "/src/shared/editor/analysis/variableReferences.ts",
  "/src/shared/editor/variableTools.ts",
);

function editor(source, language = "python", readOnly = false) {
  return EditorState.create({
    doc: source.replace("|", ""), selection: { anchor: source.indexOf("|") },
    extensions: [codeLanguageExtensions(language), history(), EditorState.readOnly.of(readOnly)],
  });
}

function renamed(source, language, name = "total") {
  const state = editor(source, language);
  return renameTransaction(state, name)?.state.doc.toString();
}

test("Python local variable includes closure, f-string and keyword calls but not fields, comments or other scopes", () => {
  const source = `x = 0
def f(x, step=1):
    def nested():
        nonlocal x
        x += step
    print(f"{x}", obj.x, "x") # x
    return x
def g(x): return x
f(x=x)`;
  const state = editor(source.replace("return x", "return x|"));
  const target = variableAt(state, "python");
  assert.equal(target.ranges.length, 6);
  assert.equal(renameTransaction(state, "total").state.doc.toString(), `x = 0
def f(total, step=1):
    def nested():
        nonlocal total
        total += step
    print(f"{total}", obj.x, "x") # x
    return total
def g(x): return x
f(total=x)`);
});

test("Python respects global, loop targets, comprehensions, defaults, aliases and nested definitions", () => {
  assert.equal(renamed("x|=0\ndef f():\n global x\n x+=1\ndef g(x=x): return x"), "total=0\ndef f():\n global total\n total+=1\ndef g(x=total): return x");
  assert.equal(renamed("x|=[1]\na=[x*x for x in x if x]\nf=lambda x: x+1"), "total=[1]\na=[x*x for x in total if x]\nf=lambda x: x+1");
  assert.equal(renamed("x=0\na=[x*|x for x in values if x]\nprint(x)"), "x=0\na=[total*total for total in values if total]\nprint(x)");
  assert.equal(renamed("for i|, j in pairs:\n    a[i] = i + j\nprint(i)"), "for total, j in pairs:\n    a[total] = total + j\nprint(total)");
  assert.equal(renamed("a|, b = data\nif b: a = b\nprint(a)", "python", "结果"), "结果, b = data\nif b: 结果 = b\nprint(结果)");
  assert.equal(renamed("import sys as s\nprint(s|)"), undefined);
});

test("C++ keeps declarations, parameters, nested blocks and for-loop variables separate", () => {
  assert.equal(renamed('int x; int f(int x|){ x++; {int x=3; x++;} return x + ::x; }', "cpp"),
    'int x; int f(int total){ total++; {int x=3; x++;} return total + ::x; }');
  assert.equal(renamed("int x|; void f(){x++; int x=3; x+=::x;}", "cpp"),
    "int total; void f(){total++; int x=3; x+=::total;}");
  assert.equal(renamed("void f(){int i; for(int i|=0;i<n;++i) a[i]=i; cout<<i;}", "cpp"),
    "void f(){int i; for(int total=0;total<n;++total) a[total]=total; cout<<i;}");
  assert.equal(renamed("void f(){int x; for(auto &x| : a) cout<<x; cout<<x;}", "cpp"),
    "void f(){int x; for(auto &total : a) cout<<total; cout<<x;}");
  assert.equal(renamed('void f(){int x|=0; o.x=x; cout<<"x"<<x; /* x */}', "cpp"),
    'void f(){int total=0; o.x=total; cout<<"x"<<total; /* x */}');
});

test("Invalid identifiers, name capture and read-only documents prevent a rename", () => {
  for (const next of ["", "x y", "0x", "class", "return", "a-b", "b"]) {
    assert.equal(renamed("a| = 1\nb = a", "python", next), undefined);
    assert.equal(renamed("int a|=0,b=a;", "cpp", next), undefined);
  }
  assert.equal(renamed("x| = 1\ndef f(total): return x + total"), undefined);
  assert.equal(renamed("def f(x|): return sum([x])", "python", "sum"), undefined);
  assert.equal(renamed("int f(int x|){int total=3; return x;}", "cpp"), undefined);
  assert.equal(renamed("x=0\n# x|"), undefined);
  assert.equal(renamed("x=0\nobj.x|"), undefined);
  const state = editor("x|=1", "python", true);
  assert.equal(canRenameVariable(state), false);
  assert.equal(renameTransaction(state, "value"), undefined);
});

test("The entire rename is one reversible edit", () => {
  const initial = editor("ans|=0\nans+=1\nprint(ans)");
  let state = renameTransaction(initial, "result").state;
  const target = () => ({ state, dispatch(tr) { state = tr.state; } });
  assert.equal(undo(target()), true);
  assert.equal(state.doc.toString(), initial.doc.toString());
  assert.equal(redo(target()), true);
  assert.equal(state.doc.toString(), "result=0\nresult+=1\nprint(result)");
});

test("C++ range sources, prototype parameters and member fields do not become global references", () => {
  assert.equal(renamed("void f(){int x[3]; for(auto x| : x) cout<<x;}", "cpp"),
    "void f(){int x[3]; for(auto total : x) cout<<total;}");
  assert.equal(renamed("int x|; void f(int &x); struct A{int x; int get(){return x;}}; int y=x;", "cpp"),
    "int total; void f(int &x); struct A{int x; int get(){return x;}}; int y=total;");
});
