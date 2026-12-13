import { insertCompletionText, pickedCompletion, snippet, type Completion } from "@codemirror/autocomplete";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { CodeLanguage } from "../../codeLanguages";
import definitions from "./templates.json";
const sources = import.meta.glob<string>("./**/*.tmpl", { query: "?raw", import: "default", eager: true });

export interface TemplateDefinition {
  language: CodeLanguage;
  trigger: string;
  description: string;
  file: string;
  snippet: boolean;
}

interface CodeTemplate extends TemplateDefinition {
  content: string;
}

interface TemplateReport {
  templates: CodeTemplate[];
  errors: string[];
}

export function loadTemplates(language?: CodeLanguage) {
  return invoke<TemplateReport>("load_code_templates", { language: language ?? null });
}

export function openTemplateFolder() {
  return invoke<void>("open_template_folder");
}

function completion(template: CodeTemplate): Completion {
  return {
    label: template.trigger,
    detail: template.description || template.file,
    type: "snippet",
    apply(view, option, from, to) {
      const text = template.content.replace(/\r\n?/g, "\n").replace(/\n$/, "");
      if (template.snippet) {
        snippet(text)(view, option, from, to);
        return;
      }
      // Plain source files can contain literal snippet delimiters, e.g. a string
      // containing ${name}. Only add the current line's base indentation.
      const { state } = view;
      const indent = state.sliceDoc(state.doc.lineAt(from).from, from);
      const content = text.replace(/\n(?=.)/g, "\n" + indent);
      view.dispatch({ ...insertCompletionText(state, content, from, to), annotations: pickedCompletion.of(option) });
    },
  };
}

export async function templateOptions(language: CodeLanguage): Promise<Completion[]> {
  const fallback = () => definitions.filter(item => item.language === language)
    .map(item => completion({ ...item, language, content: sources["./" + item.file] }));
  if (!isTauri()) return fallback();
  try {
    const { templates } = await loadTemplates(language);
    return templates.map(completion);
  } catch {
    return fallback();
  }
}
