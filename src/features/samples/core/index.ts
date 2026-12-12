import { t } from "../../../i18n";
import type { CodeLanguage } from "../../../shared/codeLanguages";
import type { SampleResult } from "../samples";
import { cppEntries, cppInput, cppSource } from "./cpp";
import { pythonEntries, pythonImports, pythonSource } from "./python";
import { entryChoices, type CoreEntry, type CoreParameter } from "./entry";
import { literal, splitReturn } from "./values";

export { defaultEntry } from "./entry";

export function findEntries(source: string, language: CodeLanguage) {
  return entryChoices(language === "python" ? pythonEntries(source) : cppEntries(source));
}

export function argumentHint({ optional, type }: CoreParameter) {
  if (optional) return t("sampleDefaultValue");
  const depth = type?.match(/\b(?:list|vector|sequence)\b/gi)?.length ?? 0;
  const value = /\b(?:str|string|char)\b/.test(type ?? "") ? '"a"'
    : /\bbool\b/.test(type ?? "") ? "true" : "1";
  if (depth) return "[".repeat(depth) + value + ", " + value + "]".repeat(depth);
  return type ? value : t("sampleScalarExample");
}

export function coreInput(language: CodeLanguage, entry: CoreEntry, args: string[]) {
  const values = entry.parameters.map(({ name, optional }, index) => {
    const text = args[index]?.trim();
    if (!text && optional) return { json: "{}", value: undefined };
    if (!text) throw new Error(t("sampleMissingArgument", { name }));
    try {
      return literal(text);
    } catch {
      throw new Error(t("sampleInvalidArgument", { name }));
    }
  });
  if (language === "python") return "[" + values.map(({ json }) => json).join(",") + "]";
  try {
    return cppInput(entry, values.map(({ value }) => value));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const parameter = entry.parameters.find(({ name }) => name === error.message);
    if (!parameter) throw error;
    const key = error instanceof RangeError ? "sampleUnsupportedType" : "sampleTypeMismatch";
    throw new Error(t(key, { name: parameter.name, type: parameter.type ?? "" }));
  }
}

export function coreProgram(language: CodeLanguage, source: string, entry: CoreEntry) {
  const marker = "__RETURN_" + crypto.randomUUID() + "__";
  const base = { entryLine: entry.line, marker };
  return language === "python"
    ? { ...base, source: pythonSource(source, entry, marker), pythonImports }
    : { ...base, source: cppSource(source, entry, marker) };
}

export function coreResult(result: SampleResult, marker: string): SampleResult {
  if (result.status !== "success") return result;
  const output = splitReturn(result.stdout ?? "", marker);
  if (!output) return { ...result, status: "failed", stderr: result.stderr || t("sampleMissingReturn") };
  return { ...result, ...output };
}
