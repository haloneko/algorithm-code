import { t } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Select } from "../../../shared/ui/Select";
import type { GraphEdgeMode, GraphFormat } from "./graphData";
import { defaultGraphOptions, pointerColors, type GraphOptions, type PointerVariable } from "./graphOptions";
import "./graph-settings.css";

const modes = [
  ["distance", "debugGraphDistance"],
  ["color", "debugGraphColor"],
  ["ignore", "debugGraphIgnore"],
  ["distanceColor", "debugGraphDistanceColor"],
  ["colorDistance", "debugGraphColorDistance"],
] as const;

function fieldExample(format: GraphFormat, mode: GraphEdgeMode) {
  if (format === "matrix") return t("debugGraphMatrixHint");
  const fields = {
    distance: "d", color: "color", ignore: "…", distanceColor: "d, color", colorDistance: "color, d",
  }[mode];
  return format === "list" ? `(v, ${fields})` : `[u, v, ${fields}]`;
}

interface GraphSettingsProps {
  id: string;
  format: GraphFormat;
  options: GraphOptions;
  available: boolean;
  nodes: number[];
  colors: ReadonlyMap<string, string>;
  variables: readonly PointerVariable[];
  globalsFailed?: boolean;
  onChange(options: GraphOptions): void;
  onClose(): void;
}

function ColorPicker({ label, value, change }: { label: string; value: string; change(color: string): void }) {
  return <input type="color" className="graph-swatch" title={label} aria-label={label} value={value}
    onChange={(event) => change(event.currentTarget.value)} />;
}

export function GraphSettings({ id, format, options, available, nodes, colors, variables, globalsFailed,
  onChange, onClose }: GraphSettingsProps) {
  const mode = options.modes[format] ?? "distance";
  const { pointers, spacing } = options;
  const choices = variables.filter(({ key }) => !pointers.some((binding) => binding.key === key));
  const full = pointers.length >= pointerColors.length;

  function addPointer(key: string) {
    const variable = choices.find((v) => v.key === key);
    if (!variable || full) return;
    const { name, global } = variable;
    const color = pointerColors.find((c) => !pointers.some((p) => p.color === c))!;
    onChange({ ...options, pointers: [...pointers, { key, name, global, color }] });
  }

  return (
    <aside className="graph-settings" id={id} aria-label={t("debugGraphSettings")}>
      <div className="graph-settings__heading">
        <strong>{t("debugGraphSettings")}</strong>
        <button type="button" className="graph-settings__reset"
          onClick={() => onChange(available ? defaultGraphOptions : { ...defaultGraphOptions, modes: options.modes })}>
          {t("debugGraphDefaults")}
        </button>
        <button type="button" className="ui-icon-button" title={t("close")} aria-label={t("close")} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <ScrollArea orientation="vertical">
        <div className="graph-settings__group">
          <div className="graph-settings__row">
            <strong>{t("debugGraphFields")}</strong>
            <code>{fieldExample(format, mode)}</code>
          </div>
          <Select<GraphEdgeMode> aria-label={t("debugGraphFields")} disabled={!available} value={mode}
            options={modes.filter(([value]) => format !== "matrix" || (value !== "distanceColor" && value !== "colorDistance"))
              .map(([value, key]) => ({ value, label: t(key) }))}
            onValueChange={(value) => onChange({ ...options, modes: { ...options.modes, [format]: value } })} />
          <label className="graph-settings__row" htmlFor={id + "-spacing"}>
            <strong>{t("debugGraphSpacing")}</strong>
            <output>{Math.round(spacing * 100)}%</output>
          </label>
          <input id={id + "-spacing"} aria-label={t("debugGraphSpacing")} type="range" min="65" max="180" step="5"
            value={Math.round(spacing * 100)} onChange={(event) => onChange({ ...options, spacing: event.target.valueAsNumber / 100 })} />
        </div>
        <div className="graph-settings__group">
          <div className="graph-settings__row">
            <strong>{t("debugGraphPointers")}</strong>
            <span>{pointers.length} / {pointerColors.length}</span>
          </div>
          <Select value="" triggerLabel={t(full ? "debugGraphPointerLimit" :
            choices.length ? "debugGraphAddPointer" : "debugGraphNoPointers")}
            disabled={!available || full || !choices.length} aria-label={t("debugGraphAddPointer")}
            options={choices.map(({ key, name, vertex, global }) => ({
              value: key, label: `${name} = ${vertex} · ${t(global ? "problemDebugVariableGlobals" : "problemDebugVariableLocals")}`,
            }))} onValueChange={addPointer} />
          {pointers.map(({ key, name, color }) => {
            const vertex = variables.find((v) => v.key === key)?.vertex;
            const missing = vertex === undefined || !nodes.includes(vertex);
            const remove = t("debugGraphRemovePointer", { name });
            return (
              <div key={key} className="graph-pointer">
                <ColorPicker label={t("debugGraphSetColor", { name })} value={color}
                  change={(value) => onChange({ ...options,
                    pointers: pointers.map((p) => p.key === key ? { ...p, color: value } : p) })} />
                <code title={name}>{name}</code>
                <span data-missing={missing || undefined}>
                  {vertex === undefined ? t("debugGraphUnavailable") :
                    missing ? t("debugGraphUnknownVertex", { id: vertex }) : `→ ${vertex}`}
                </span>
                <button type="button" className="ui-icon-button" aria-label={remove} title={remove}
                  onClick={() => onChange({ ...options, pointers: pointers.filter((p) => p.key !== key) })}>
                  <Icon name="close" size={13} />
                </button>
              </div>
            );
          })}
          <p>{t("debugGraphPointerHint")}</p>
          {globalsFailed && <p role="status">{t("debugGraphGlobalsFailed")}</p>}
        </div>
        {colors.size > 0 && <div className="graph-settings__group">
          <strong>{t("debugGraphPalette")}</strong>
          <div className="graph-settings__colors">
            {Array.from(colors, ([name, value]) => (
              <label key={name} title={name}>
                <ColorPicker label={t("debugGraphSetColor", { name })} value={value}
                  change={(color) => onChange({ ...options, colors: new Map(options.colors).set(name, color) })} />
                <code>{name}</code>
              </label>
            ))}
          </div>
        </div>}
      </ScrollArea>
    </aside>
  );
}
