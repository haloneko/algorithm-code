import { cppLanguage as cpp } from "@codemirror/lang-cpp";
import { pythonLanguage as python } from "@codemirror/lang-python";
import { highlightTree, styleTags, tagHighlighter, tags } from "@lezer/highlight";
import type { CodeLanguage } from "../codeLanguages";

// Extend the parsers' existing tags only where a more specific syntax context is available.
export const cppLanguage = cpp.configure({
  props: [styleTags({
    "NamespaceDefinition/Identifier UsingDeclaration/Identifier": tags.namespace,
    "FunctionDeclarator/FieldIdentifier": tags.function(tags.definition(tags.propertyName)),
    "FunctionDeclarator/ScopedIdentifier/Identifier": tags.function(tags.definition(tags.variableName)),
    "TemplateFunction/Identifier TemplateFunction/ScopedIdentifier/Identifier": tags.function(tags.variableName),
    "TemplateMethod/FieldIdentifier": tags.function(tags.propertyName),
    "Enumerator/Identifier": tags.constant(tags.variableName),
    "AttributeName!": tags.annotation,
    "PreprocDirective/Identifier MacroName": tags.macroName,
  })],
});

export const pythonLanguage = python.configure({
  props: [styleTags({
    "Decorator/At Decorator/VariableName Decorator/.": tags.annotation,
    "ClassDefinition/ArgList/VariableName": tags.className,
    "TypeDefinition/VariableName TypeParam/VariableName": tags.typeName,
    "TypeDef/...": tags.special(tags.typeName),
    "FormatReplacement/{ FormatReplacement/} FormatConversion FormatSpec FormatSpec/:": tags.escape,
  })],
});

export const codeHighlighter = tagHighlighter([
  { tag: tags.keyword, class: "code-syntax-keyword" },
  { tag: tags.controlKeyword, class: "code-syntax-control" },
  { tag: [tags.modifier, tags.operatorKeyword], class: "code-syntax-modifier" },
  { tag: tags.standard(tags.typeName), class: "code-syntax-type" },
  { tag: tags.special(tags.typeName), class: "code-syntax-type-hint" },
  { tag: [tags.typeName, tags.className], class: "code-syntax-class" },
  { tag: tags.namespace, class: "code-syntax-namespace" },
  { tag: [tags.labelName, tags.tagName, tags.annotation, tags.macroName], class: "code-syntax-label" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: "code-syntax-function" },
  { tag: tags.variableName, class: "code-syntax-variable" },
  { tag: tags.propertyName, class: "code-syntax-property" },
  { tag: [tags.bool, tags.null, tags.constant(tags.variableName)], class: "code-syntax-constant" },
  { tag: tags.number, class: "code-syntax-number" },
  { tag: [tags.string, tags.regexp], class: "code-syntax-string" },
  { tag: tags.escape, class: "code-syntax-escape" },
  { tag: tags.operator, class: "code-syntax-operator" },
  { tag: tags.comment, class: "code-syntax-comment" },
  { tag: tags.meta, class: "code-syntax-meta" },
]);

const languages = { cpp: cppLanguage, python: pythonLanguage };

export async function highlightCode(source: string, language: CodeLanguage) {
  const parser = languages[language].parser;
  const parts: { from: number; to: number; className?: string }[] = [];
  let position = 0;
  highlightTree(parser.parse(source), codeHighlighter, (from, to, className) => {
    if (from > position) parts.push({ from: position, to: from });
    parts.push({ from, to, className });
    position = to;
  });
  if (position < source.length) parts.push({ from: position, to: source.length });
  return parts;
}
