import { StateEffect, StateField } from "@codemirror/state";
import type { Locale } from "../../i18n";

interface DiagnosticOptions {
  environment?: { pythonBuiltins: ReadonlySet<string>; cppPrefix: string };
  locale?: Locale;
}

export const setDiagnosticOptions = StateEffect.define<DiagnosticOptions>();
export const diagnosticOptions = StateField.define<DiagnosticOptions>({
  create: () => ({}),
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setDiagnosticOptions)) return effect.value;
    return value;
  },
});
