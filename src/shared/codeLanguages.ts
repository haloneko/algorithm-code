export const codeLanguageOptions = [
  { value: "cpp", label: "C++" },
  { value: "python", label: "Python" },
] as const;

export type CodeLanguage = (typeof codeLanguageOptions)[number]["value"];

export function languageForFileName(name?: string): CodeLanguage | undefined {
  const extension = name?.toLowerCase().split(".").pop();
  if (extension === "py" || extension === "pyw") return "python";
  if (extension === "cpp" || extension === "cc" || extension === "cxx" ||
    extension === "h" || extension === "hh" || extension === "hpp") return "cpp";
  return undefined;
}
