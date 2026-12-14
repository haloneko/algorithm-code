import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { t } from "../../../i18n";
import { loadTemplates, openTemplateFolder } from "../../../shared/editor/templates";
import { codeLanguageOptions } from "../../../shared/codeLanguages";
import { getFontOptions } from "../../../shared/fonts";
import { Select } from "../../../shared/ui/Fields";
import { NumberSetting } from "../NumberSetting";
import type { SettingsSectionProps } from "../view";

function TemplateSettings() {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{ count?: number; errors: string[] }>();
  async function run(open: boolean) {
    setBusy(true);
    setReport(undefined);
    try {
      if (open) await openTemplateFolder();
      else {
        const { templates, errors } = await loadTemplates();
        setReport({ count: templates.length, errors });
      }
    } catch (error) {
      setReport({ errors: [t(open ? "templateOpenError" : "templateLoadError") + " · " + String(error)] });
    } finally {
      setBusy(false);
    }
  }
  return <>
    <div className="settings-row">
      <span>{t("codeTemplates")}</span>
      <div className="template-actions">
        <button type="button" disabled={busy} onClick={() => void run(true)}>{t("templateOpen")}</button>
        <button type="button" disabled={busy} onClick={() => void run(false)}>{t("templateCheck")}</button>
      </div>
    </div>
    <p className="settings-hint">{t("templateHint")}</p>
    {report && <div className="settings-hint" role="status" data-selectable>
      {report.count !== undefined && t("templateLoaded", { total: report.count })}
      {report.errors.map((error, i) => <p key={i} className="template-error">{error}</p>)}
    </div>}
  </>;
}

export default function EditorSection({ settings, saving, saveChanges }: SettingsSectionProps) {
  const presets = getFontOptions();

  const followInterface = { value: "interface", label: t("followInterface") } as const;
  const fontOptions = [followInterface, ...presets];
  const diagnosticLanguages = [
    { value: "original", label: t("editorDiagnosticOriginal") },
    { value: "localized", label: t("editorDiagnosticLocalized") },
  ] as const;
  const sizeModeOptions = [followInterface, { value: "custom", label: t("editorFontSizeCustom") }] as const;

  return (
    <>
      <div className="settings-row">
        <label id="settings-editor-language-label" htmlFor="settings-editor-language">
          {t("editorDefaultLanguage")}
        </label>
        <Select id="settings-editor-language" aria-labelledby="settings-editor-language-label"
          value={settings.editorDefaultLanguage} options={codeLanguageOptions} disabled={saving}
          onValueChange={(editorDefaultLanguage) => void saveChanges({ editorDefaultLanguage })} />
      </div>
      <div className="settings-row">
        <label id="settings-diagnostic-language-label" htmlFor="settings-diagnostic-language">
          {t("editorDiagnosticLanguage")}
        </label>
        <Select id="settings-diagnostic-language" aria-labelledby="settings-diagnostic-language-label"
          value={settings.editorDiagnosticLanguage} options={diagnosticLanguages} disabled={saving}
          onValueChange={(editorDiagnosticLanguage) => void saveChanges({ editorDiagnosticLanguage })} />
      </div>
      <div className="settings-row">
        <label id="settings-editor-font-label" htmlFor="settings-editor-font">{t("editorFont")}</label>
        <Select id="settings-editor-font" aria-labelledby="settings-editor-font-label"
          value={settings.editorFont} options={fontOptions} disabled={saving}
          onValueChange={(editorFont) => void saveChanges({ editorFont })} />
      </div>
      <div className="settings-row">
        <label id="settings-editor-font-size-mode-label" htmlFor="settings-editor-font-size-mode">
          {t("editorFontSizeMode")}
        </label>
        <Select id="settings-editor-font-size-mode" aria-labelledby="settings-editor-font-size-mode-label"
          value={settings.editorFontSizeMode} options={sizeModeOptions} disabled={saving}
          onValueChange={(editorFontSizeMode) => void saveChanges({ editorFontSizeMode })} />
      </div>
      {settings.editorFontSizeMode === "custom" && (
        <NumberSetting id="settings-editor-font-size" setting="editorFontSize" label={t("editorFontSize")}
          invalidMessage={t("editorFontSizeInvalid")} min={8} max={40}
          value={settings.editorFontSize} saveChanges={saveChanges} />
      )}
      {isTauri() && <TemplateSettings />}
    </>
  );
}
