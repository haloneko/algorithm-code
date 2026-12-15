import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useMemo, useState } from "react";
import { t } from "../../i18n";
import { codeLanguageOptions, languageForFileName, type CodeLanguage } from "../../shared/codeLanguages";
import { type TemplateDefinition, openTemplateFolder } from "../../shared/editor/templates";
import { useFileSession } from "../../shared/fileSession";
import { Icon } from "../../shared/Icon";
import { Input, Select, Switch } from "../../shared/ui/Fields";
import { ScrollArea } from "../../shared/ui/ScrollArea";
import { SidebarDisclosure } from "../../workspace/SidebarDisclosure";
import "./templates.css";

interface Directory {
  root: string;
  definitions: TemplateDefinition[];
  files: string[];
  errors: string[];
}

interface Row { file: string; definition?: TemplateDefinition }
interface Tree { folders: Map<string, Tree>; rows: Row[] }

function buildTree(directory?: Directory) {
  const root: Tree = { folders: new Map(), rows: [] };
  const unused = new Set(directory?.files);
  function add(file: string, definition?: TemplateDefinition) {
    let node = root;
    for (const name of file.split("/").slice(0, -1)) {
      if (!node.folders.has(name)) node.folders.set(name, { folders: new Map(), rows: [] });
      node = node.folders.get(name)!;
    }
    node.rows.push({ file, definition });
  }
  for (const item of directory?.definitions ?? []) {
    const file = item.file.replaceAll("\\", "/");
    unused.delete(file);
    add(file, item);
  }
  for (const file of unused) add(file);
  return root;
}

function Folder({ name, children }: React.PropsWithChildren<{ name: string }>) {
  const id = useId();
  const [expanded, setExpanded] = useState(true);
  return <div>
    <button aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Icon name="chevronRight" /><span className="workbench-sidebar__label">{name}</span>
    </button>
    <SidebarDisclosure id={id} expanded={expanded}>
      <div className="templates-children">{children}</div>
    </SidebarDisclosure>
  </div>;
}

function inferLanguage(file: string) {
  return languageForFileName(file.replace(/\.tmpl$/, ""));
}

const manifest = "templates.json";

export function TemplatePanel({ active = true }: { active?: boolean }) {
  const files = useFileSession();
  const [directory, setDirectory] = useState<Directory>();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<{ previous?: TemplateDefinition; draft: TemplateDefinition }>();
  const tree = useMemo(() => buildTree(directory), [directory]);

  useEffect(() => {
    if (!active || !isTauri()) return;
    let current = true;
    void invoke<Directory>("template_directory").then(result => {
      if (current) { setDirectory(result); setError(""); }
    }, cause => { if (current) setError(String(cause)); });
    return () => { current = false; };
  }, [active, revision, files.folderRevision]);

  const opened = (file: string) => directory && files.findOpenPath(directory.root + "/" + file);
  const selected = (file: string) => opened(file) === files.activeId;
  const showError = (cause: unknown) => setError(String(cause));
  const open = (file: string, language?: CodeLanguage) =>
    files.openTemplate(file, language).catch(showError);

  function edit(file = "", previous?: TemplateDefinition) {
    setError("");
    setForm({ previous, draft: previous ?? {
      language: inferLanguage(file) ?? files.language ?? "python", trigger: "!" + (file.split("/").pop() ?? "").split(".")[0],
      file, description: "", snippet: false,
    } });
  }

  const draft = form?.draft;
  const defaultName = draft && draft.trigger.slice(1) + (draft.language === "python" ? ".py" : ".cpp");
  function patch(fields: Partial<TemplateDefinition>) {
    if (form) setForm({ ...form, draft: { ...form.draft, ...fields } });
  }

  async function save(disable = false) {
    if (!form || busy) return;
    if (opened(manifest)) return setError(t("templateClosed"));
    const { previous, draft } = form;
    const next = disable ? null : { ...draft, file: draft.file.trim() || defaultName! };
    const triggerChanged = next && (previous?.trigger !== next.trigger || previous.language !== next.language);
    if (triggerChanged && directory?.definitions.some(d => d.trigger === next.trigger && d.language === next.language)) {
      return setError(t("templateConflict"));
    }
    setBusy(true);
    try {
      await invoke("update_code_template", { previous: previous ?? null, next });
      setForm(undefined);
      refresh(n => n + 1);
      if (next && !previous) await open(next.file, next.language);
    } catch (cause) { showError(cause); }
    finally { setBusy(false); }
  }

  async function remove(file: string, previous?: TemplateDefinition) {
    if (busy || files.busy) return;
    if (opened(file)) return setError(t("templateCloseSource", { file }));
    if (opened(manifest)) return setError(t("templateClosed"));
    if (!window.confirm(t("templateDeleteConfirm", { file }))) return;
    setBusy(true);
    try {
      await invoke("delete_code_template", { file, previous: previous ?? null });
      if (form?.draft.file.replaceAll("\\", "/") === file) setForm(undefined);
      refresh(n => n + 1);
    } catch (cause) {
      setError(cause === "templateShared" ? t("templateShared") : String(cause));
    } finally { setBusy(false); }
  }

  function renderTree(node: Tree): React.ReactNode {
    return <>
      {[...node.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) =>
        <Folder key={name} name={name}>{renderTree(child)}</Folder>)}
      {[...node.rows].sort((a, b) => a.file.localeCompare(b.file)).map(({ file, definition }, index) => {
        const language = definition?.language ?? inferLanguage(file);
        const label = definition ? t("templateEdit") : t("templateEnable");
        return <div className="templates-row" key={file + index}>
          <button aria-current={selected(file)} title={definition?.description || file} disabled={busy} onClick={() => open(file, language)}>
            <Icon name={language === "cpp" ? "fileCpp" : language ? "filePython" : "fileGeneric"} />
            <span className="workbench-sidebar__label">{file.split("/").pop()}</span>
            {definition && <span className="templates-trigger">{definition.trigger}</span>}
          </button>
          <button className="templates-tool" disabled={busy} aria-label={label + " " + file} title={label}
            onClick={() => edit(file, definition)}><Icon name={definition ? "settings" : "plus"} /></button>
          <button className="templates-tool templates-delete" disabled={busy || files.busy}
            title={t("templateDelete")} aria-label={t("templateDelete") + " " + file}
            onClick={() => remove(file, definition)}><Icon name="trash" /></button>
        </div>;
      })}
    </>;
  }

  return <nav className="templates" aria-label={t("codeTemplates")}>
    <header className="templates-row">
      <strong className="workbench-sidebar__label">{t("codeTemplates")}</strong>
      <button className="templates-tool" title={t("templateNew")} aria-label={t("templateNew")}
        disabled={busy || !directory} onClick={() => edit()}><Icon name="plus" /></button>
      <button className="templates-tool" title={t("templateRefresh")} aria-label={t("templateRefresh")}
        onClick={() => refresh(n => n + 1)}><Icon name="refresh" /></button>
    </header>
    {(draft || error || !!directory?.errors.length) && <ScrollArea className="templates-details" orientation="vertical">
      {draft && <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <strong>{form.previous ? t("templateEdit") : t("templateNew")}</strong>
        <Select value={draft.language} options={codeLanguageOptions} aria-label={t("templateLang")}
          onValueChange={language => patch({ language })} />
        <label>{t("templateTrigger")}
          <Input autoFocus required pattern="![\p{L}\p{N}_\-]+" value={draft.trigger}
            onChange={e => patch({ trigger: "!" + e.target.value.replace(/^!+/, "") })} />
        </label>
        <label>{t("templateFile")}
          <Input disabled={!!form.previous} placeholder={defaultName} value={draft.file}
            onChange={e => patch({ file: e.target.value })} />
        </label>
        <Input aria-label={t("templateDescription")} placeholder={t("templateDescription")}
          value={draft.description} onChange={e => patch({ description: e.target.value })} />
        <label className="templates-row">{t("templateSnippet")}
          <Switch checked={draft.snippet} onChange={e => patch({ snippet: e.target.checked })} />
        </label>
        <div className="templates-row">
          <button disabled={busy} type="submit">{t("save")}</button>
          <button disabled={busy} type="button" onClick={() => { setForm(undefined); setError(""); }}>{t("cancel")}</button>
        </div>
        {form.previous && <button type="button" disabled={busy} title={t("templateKeep")}
          onClick={() => save(true)}>{t("templateDisable")}</button>}
      </form>}
      {error && <p role="alert">{error}</p>}
      {directory?.errors.map((message, i) => <p key={i} role="alert">{message}</p>)}
    </ScrollArea>}
    <ScrollArea className="templates-tree" orientation="vertical">
      {renderTree(tree)}
      <button className="templates-config" disabled={busy} aria-current={selected(manifest)} onClick={() => open(manifest)}>
        <Icon name="editor" />{manifest}
      </button>
      <button onClick={() => openTemplateFolder().catch(showError)}>{t("templateOpen")}</button>
    </ScrollArea>
  </nav>;
}
