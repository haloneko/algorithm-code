import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { t, type MessageKey } from "../../../i18n";
import { debugTimeoutMessages } from "../../../shared/debugDiagnostics";
import { Icon, type IconName } from "../../../shared/Icon";
import { checkRunDebugEnvironment, installPyright, openCppDownload, type RunDebugProgress, type RunDebugReport } from "./runDebugDiagnostics";
import "./run-debug-settings.css";

const toolLabels = {
  cpp: "runDebugCompiler",
  python: "runDebugPython",
  gdb: "runDebugGdb",
  clangd: "runDebugClangd",
  pyright: "runDebugPyright",
} as const satisfies Record<RunDebugReport["tools"][number]["id"], MessageKey>;

const checkLabels = {
  cppRun: "runDebugCppRun",
  pythonRun: "runDebugPythonRun",
  cppDebug: "runDebugCppDebug",
  pythonDebug: "runDebugPythonDebug",
} as const satisfies Record<RunDebugReport["checks"][number]["id"], MessageKey>;

type Tool = RunDebugReport["tools"][number];
type HealthCheck = RunDebugReport["checks"][number];
type Status = Tool["status"] | RunDebugProgress["status"];

const toolIds = Object.keys(toolLabels) as Tool["id"][];
const checkIds = Object.keys(checkLabels) as HealthCheck["id"][];

const statusLabels = {
  checking: "runDebugChecking",
  ready: "runDebugReady",
  missing: "runDebugMissing",
  failed: "runDebugFailed",
  unchecked: "runDebugUnchecked",
  busy: "runDebugBusy",
} as const satisfies Record<Status, MessageKey>;

const statusIcons = {
  checking: "spinner",
  ready: "check",
  missing: "warning",
  failed: "close",
  unchecked: "pending",
  busy: "pending",
} as const satisfies Record<Status, IconName>;

interface CheckState {
  report?: RunDebugReport;
  checking?: "detect" | "test" | "install";
  installError?: string;
  progress?: Partial<Record<HealthCheck["id"], RunDebugProgress>>;
  failed?: boolean;
}

function DiagnosticDetail({ detail }: { detail?: string }) {
  if (!detail) return null;
  if (detail.length <= 160 && !/[\r\n]/.test(detail)) {
    return <p className="run-debug-settings__detail" data-selectable>{detail}</p>;
  }
  return (
    <details className="run-debug-settings__disclosure">
      <summary>{t("errorDetails")}</summary>
      <p className="run-debug-settings__detail" data-selectable>{detail}</p>
    </details>
  );
}

function CompilerDownload() {
  const [fallback, setFallback] = useState<string>();
  return fallback
    ? <code className="run-debug-settings__path" data-selectable role="alert">{fallback}</code>
    : <button type="button" onClick={() => void openCppDownload().catch(error => setFallback(String(error)))}>
        {t("runDebugDownloadGcc")}
      </button>;
}

function DiagnosticStatus({ status, checked }: { status: Status; checked?: boolean }) {
  const message = checked && status === "ready" ? "runDebugPassed" : statusLabels[status];
  return (
    <span className="run-debug-settings__badge" data-status={status} role={checked ? "status" : undefined}>
      <Icon name={statusIcons[status]} size={12} />{t(message)}
    </span>
  );
}

export default function RunDebugSection() {
  const toolchainHeading = useId();
  const healthHeading = useId();
  const pending = useRef<symbol | undefined>(undefined);
  const [state, setState] = useState<CheckState>({});
  const desktop = isTauri();
  const { report, checking, progress, failed } = state;
  const testing = checking === "test";
  const installing = checking === "install";
  const pythonReady = report?.tools.some(({ id, status }) => id === "python" && status === "ready");

  async function install() {
    if (!desktop || !report || !pythonReady || pending.current) return;
    const request = Symbol();
    pending.current = request;
    setState({ report, checking: "install" });
    try {
      const pyright = await installPyright();
      if (pending.current === request) {
        setState({ report: { ...report, tools: report.tools.map((tool) => tool.id === "pyright" ? pyright : tool) } });
      }
    } catch (error) {
      if (pending.current === request) setState({ report, installError: String(error) });
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }

  const refresh = useCallback(async (runSelfTests: boolean) => {
    if (!desktop || pending.current) return;
    const request = Symbol();
    pending.current = request;
    setState(({ report }) => ({ report, checking: runSelfTests ? "test" : "detect" }));
    try {
      const report = await checkRunDebugEnvironment(runSelfTests, runSelfTests ? (progress) => {
        if (pending.current !== request) return;
        setState((previous) => ({ ...previous, progress: { ...previous.progress, [progress.id]: progress } }));
      } : undefined);
      if (pending.current === request) setState({ report });
    } catch {
      if (pending.current === request) setState(({ report }) => ({ report, failed: true }));
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }, [desktop]);

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => { if (mounted) void refresh(false); });
    return () => {
      mounted = false;
      pending.current = undefined;
    };
  }, [refresh]);

  const unavailable = !desktop || checking !== undefined;
  const notice = !desktop ? t("runDebugDesktop") : failed ? t("runDebugLoadFailed")
    : checking === "detect" ? t("runDebugDetecting") : "";

  return (
    <div className="run-debug-settings">
      <section aria-labelledby={toolchainHeading}>
        <header className="run-debug-settings__header">
          <h2 id={toolchainHeading}>{t("runDebugToolchain")}</h2>
          <div className="run-debug-settings__actions">
            <button type="button" aria-disabled={unavailable || undefined} onClick={() => void refresh(false)}>
              {t("runDebugRefresh")}
            </button>
            <button type="button" className="run-debug-settings__primary" aria-disabled={unavailable || undefined}
              aria-busy={testing || undefined}
              onClick={() => void refresh(true)}>
              {testing ? t("runDebugTesting") : t("runDebugSelfTest")}
            </button>
          </div>
        </header>
        <p role={failed ? "alert" : "status"} className="run-debug-settings__notice" data-error={failed || undefined}>{notice}</p>
        <ul className="run-debug-settings__rows" aria-busy={!!checking || undefined}>
          {toolIds.map((id) => {
            const tool = report?.tools.find((tool) => tool.id === id);
            const offerInstall = id === "pyright" && tool && tool.status !== "ready";
            return (
              <li key={id} className="run-debug-settings__row">
                <div className="run-debug-settings__row-heading">
                  <h3>{t(toolLabels[id])}</h3>
                  <div className="run-debug-settings__actions">
                    {id === "cpp" && tool?.status === "missing" && <CompilerDownload />}
                    {offerInstall && pythonReady && (
                      <button type="button" aria-disabled={unavailable || undefined} aria-busy={installing || undefined}
                        onClick={() => void install()}>
                        {t(installing ? "runDebugInstallingPyright" : "runDebugInstallPyright")}
                      </button>
                    )}
                    <DiagnosticStatus status={id === "pyright" && installing ? "checking" : tool?.status ?? "unchecked"} />
                  </div>
                </div>
                {tool?.version && <p className="run-debug-settings__version" data-selectable>
                  {tool.provider && `${tool.provider} · `}{tool.version}
                </p>}
                {tool?.path && <code className="run-debug-settings__path" data-selectable>{tool.path}</code>}
                {offerInstall && (
                  <p className="run-debug-settings__detail">{t(pythonReady ? "runDebugPyrightHint" : "runDebugPyrightPython")}</p>
                )}
                {id === "pyright" && state.installError ? (
                  <div role="alert">
                    <p className="run-debug-settings__notice" data-error>{t("runDebugPyrightFailed")}</p>
                    <DiagnosticDetail detail={state.installError} />
                  </div>
                ) : id === "clangd" && tool?.status === "missing"
                  ? <DiagnosticDetail detail={t("runDebugClangdHint")} />
                  : !(id === "pyright" && tool?.status === "missing") && <DiagnosticDetail detail={tool?.detail} />}
              </li>
            );
          })}
        </ul>
        {report?.tools.some((tool) => tool.id !== "pyright" && tool.id !== "clangd" && tool.status === "missing") && (
          <p className="run-debug-settings__hint">{t("runDebugMissingToolHint")}</p>
        )}
      </section>
      <section aria-labelledby={healthHeading}>
        <h2 id={healthHeading}>{t("runDebugHealth")}</h2>
        <ul className="run-debug-settings__rows" aria-busy={checking === "detect" || undefined}>
          {checkIds.map((id) => {
            const check = testing ? progress?.[id] : report?.checks.find((check) => check.id === id);
            const timeout = check?.phase && t(debugTimeoutMessages[check.phase]);
            return (
              <li key={id} className="run-debug-settings__row">
                <div className="run-debug-settings__row-heading">
                  <h3>{t(checkLabels[id])}</h3>
                  <DiagnosticStatus status={check?.status ?? "unchecked"} checked />
                </div>
                {timeout && <p className="run-debug-settings__detail">{timeout}</p>}
                <DiagnosticDetail detail={check?.detail === timeout ? undefined : check?.detail} />
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
