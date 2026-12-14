import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { Icon } from "../../shared/Icon";
import { Input } from "../../shared/ui/Fields";
import { canLoadDebugVariables, type LocalDebug } from "./localDebug";
import { valueKind } from "./variableValue";

const limit = 32;
const drafts = new Map<string, string[]>();

function readExpressions(key: string, saved: boolean): string[] {
  if (!saved) return drafts.get(key) ?? [];
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data)) return [...new Set(data.filter((v): v is string =>
      typeof v === "string" && !!v.trim() && v.length <= 256 && !/[\x00-\x1f\x7f]/.test(v)))].slice(0, limit);
  } catch { /* Storage may be unavailable. */ }
  return drafts.get(key) ?? [];
}

type Results = {
  session: number; frame: number; revision: number;
  values: Map<string, string>; changed: Set<string>;
};

export function DebugWatch({ state, holdPause }: { state: LocalDebug; holdPause: boolean }) {
  const key = "debug.watch:" + (state.watchPath || state.problemId);
  const [expressions, setExpressions] = useState(() => readExpressions(key, !!state.watchPath));
  const [editing, setEditing] = useState<number>();
  const [collapsed, setCollapsed] = useState(false);
  const [result, setResult] = useState<Results>();
  const { sessionId: session, variableRevision: revision, selectedFrame: frame, watchExpressions } = state;
  const ready = canLoadDebugVariables(state) && frame !== undefined;

  useEffect(() => {
    if (!ready || !expressions.length || collapsed) return;
    let cancelled = false;
    watchExpressions(frame, expressions).catch(() => []).then(rows => {
      if (cancelled) return;
      const values = new Map(rows.map(row => [row.name, row.value]));
      setResult(previous => {
        const changed = new Set<string>();
        if (previous?.session === session && previous.frame === frame) {
          for (const [name, value] of values) {
            if (previous.values.has(name) && (previous.values.get(name) !== value ||
                (previous.revision === revision && previous.changed.has(name)))) changed.add(name);
          }
        }
        return { session, frame, revision, values, changed };
      });
    });
    return () => { cancelled = true; };
  }, [session, revision, frame, ready, watchExpressions, expressions, collapsed]);

  function save(next: string[]) {
    setEditing(undefined);
    setExpressions(next);
    if (state.watchPath) {
      try {
        if (next.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
        return;
      } catch { /* Keep the expressions for this window. */ }
    }
    if (next.length) drafts.set(key, next);
    else drafts.delete(key);
  }

  function input(index: number) {
    return <Input key={index} autoFocus maxLength={256} spellCheck={false} defaultValue={expressions[index] ?? ""}
      aria-label={t("debugWatchExpression")}
      onFocus={e => e.currentTarget.select()} onBlur={() => setEditing(undefined)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") setEditing(undefined);
        if (e.key !== "Enter") return;
        e.preventDefault();
        const value = e.currentTarget.value.trim().replace(/\t/g, " ");
        if (!value || expressions.includes(value)) return setEditing(undefined);
        const next = [...expressions];
        next[index] = value;
        save(next);
      }} />;
  }

  const visible = result?.session === session && result.frame === frame && (ready || holdPause);
  return <section className="problem-debug__section debug-watch">
    <div className="debug-watch__header">
      <h3><button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        <Icon name="chevronRight" size={12} />{t("debugWatch")}
      </button></h3>
      <button className="problem-debug__action" disabled={expressions.length >= limit} type="button"
        aria-label={t("debugWatchAdd")} title={t("debugWatchAdd")}
        onClick={() => { setCollapsed(false); setEditing(expressions.length); }}>
        <Icon name="plus" size={14} />
      </button>
    </div>
    {!collapsed && <>
      {expressions.map((expression, index) => {
        if (editing === index) return input(index);
        const value = visible ? result.values.get(expression) : undefined;
        const text = value ?? (visible && result.revision === revision ? t("debugWatchUnavailable") : "…");
        return <div className="debug-watch__row" key={expression}>
          <button type="button" className="debug-watch__expression" title={expression + " = " + text}
            aria-label={t("debugWatchEdit", { expression }) + " · " + text} onClick={() => setEditing(index)}>
            <span>{expression}</span> = <span data-kind={valueKind("", text)}
              data-changed={visible && result.changed.has(expression) || undefined}>{text}</span>
          </button>
          <button type="button" className="problem-debug__action" aria-label={t("debugWatchRemove", { expression })}
            title={t("debugWatchRemove", { expression })} onClick={() => save(expressions.filter(e => e !== expression))}>
            <Icon name="close" size={13} />
          </button>
        </div>;
      })}
      {editing === expressions.length && input(editing)}
    </>}
  </section>;
}
