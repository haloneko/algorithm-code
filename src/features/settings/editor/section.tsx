import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { t } from "../../../i18n";
import { loadTemplates, openTemplateFolder } from "../../../shared/editor/templates";
import { codeLanguageOptions } from "../../../shared/codeLanguages";
import { getFontOptions } from "../../../shared/fonts";
import { Select, Switch } from "../../../shared/ui/Fields";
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
  const cursorOptions = [
    { value: "line", label: t("editorCursorLine") },
    { value: "line-thin", label: t("editorCursorThinLine") },
    { value: "block", label: t("editorCursorBlock") },
    { value: "block-outline", label: t("editorCursorOutline") },
    { value: "underline", label: t("editorCursorUnderline") },
    { value: "underline-thin", label: t("editorCursorThinUnderline") },
  ] as const;
  const blinkingOptions = [
    { value: "blink", label: t("editorBlinkDefault") },
    { value: "smooth", label: "smooth" },
    { value: "phase", label: "phase" },
    { value: "expand", label: "expand" },
    { value: "solid", label: "solid" },
  ] as const;
  const highlightOptions = [
    { value: "line", label: t("editorHighlightLine") },
    { value: "gutter", label: t("editorHighlightGutter") },
    { value: "all", label: t("editorHighlightAll") },
    { value: "none", label: t("editorHighlightNone") },
  ] as const;

  return (
    <>
      <div className="settings-row">
        <label htmlFor="settings-restore-workspace">{t("restoreWorkspace")}</label>
        <Switch id="settings-restore-workspace" checked={settings.restoreWorkspace === "on"} disabled={saving}
          onChange={event => void saveChanges({ restoreWorkspace: event.target.checked ? "on" : "off" })} />
      </div>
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
      {(["editorCursorStyle", "editorOvertypeCursorStyle"] as const).map(key => (
        <div className="settings-row" key={key}>
          <label id={key + "-label"} htmlFor={key}>{t(key)}</label>
          <Select id={key} aria-labelledby={key + "-label"} options={cursorOptions}
            value={settings[key]} disabled={saving} onValueChange={value => void saveChanges({ [key]: value })} />
        </div>
      ))}
      <p className="settings-hint">{t("editorOvertypeHint")}</p>
      <div className="settings-row">
        <label id="editorCursorBlinking-label" htmlFor="editorCursorBlinking">{t("editorCursorBlinking")}</label>
        <Select id="editorCursorBlinking" aria-labelledby="editorCursorBlinking-label" options={blinkingOptions}
          value={settings.editorCursorBlinking} disabled={saving}
          onValueChange={editorCursorBlinking => void saveChanges({ editorCursorBlinking })} />
      </div>
      <div className="settings-row">
        <label id="editorLineHighlight-label" htmlFor="editorLineHighlight">{t("editorLineHighlight")}</label>
        <Select id="editorLineHighlight" aria-labelledby="editorLineHighlight-label" options={highlightOptions}
          value={settings.editorLineHighlight} disabled={saving}
          onValueChange={editorLineHighlight => void saveChanges({ editorLineHighlight })} />
      </div>
      {isTauri() && <TemplateSettings />}
    </>
  );
}
