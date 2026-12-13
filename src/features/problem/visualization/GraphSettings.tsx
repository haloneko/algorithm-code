import { t, type MessageKey } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Select } from "../../../shared/ui/Select";
import type { BindingRange, ResolveScope } from "../debugScopes";
import type { GraphEdgeMode, GraphFormat } from "./graphData";
import { bindingName, boundVariable, defaultGraphOptions, pointerBinding, pointerColors, stateBinding, stateLabel,
  type GraphOptions, type PointerVariable,
  type StateVariable, type VertexStates } from "./graphOptions";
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
  lists: readonly StateVariable[];
  states?: VertexStates;
  stateColors: ReadonlyMap<number, string>;
  stateError?: MessageKey;
  resolveScope?: ResolveScope;
  globalsFailed?: boolean;
  onChange(options: GraphOptions): void;
  onClose(): void;
}

function ColorPicker({ label, value, change }: { label: string; value: string; change(color: string): void }) {
  return <input type="color" className="graph-swatch" title={label} aria-label={label} value={value}
    onChange={(event) => change(event.currentTarget.value)} />;
}

function scopeLabel({ frame, global }: PointerVariable | StateVariable) {
  return frame ? `${frame.name} #${frame.id}` : t(global ? "problemDebugVariableGlobals" : "problemDebugVariableLocals");
}

function RangeSelect({ label, value, available, change }: {
  label: string; value: BindingRange; available: boolean; change(value: BindingRange): void;
}) {
  return <Select<BindingRange> className="ui-select--quiet graph-binding" aria-label={label} title={label}
    value={value} disabled={!available} onValueChange={change} options={[
      { value: "visible", label: t("debugGraphVisible") },
      { value: "fixed", label: t("debugGraphFixed") },
      { value: "global", label: t("debugGraphGlobalOnly") },
    ]} />;
}

export function GraphSettings({ id, format, options, available, nodes, colors, variables, lists, states, stateColors, stateError, globalsFailed, resolveScope,
  onChange, onClose }: GraphSettingsProps) {
  const mode = options.modes[format] ?? "distance";
  const { pointers, spacing, stateList } = options;
  const used = new Set(pointers.flatMap((pointer) => [pointer.key, boundVariable(pointer, variables, resolveScope)?.key]));
  const choices = variables.filter((variable) => !used.has(variable.key));
  const stateName = stateList && bindingName(stateList);
  const stateChoices = [...lists.filter((list) => list.global), ...lists.filter((list) => !list.global)];
  const full = pointers.length >= pointerColors.length;

  function addPointer(key: string) {
    const variable = choices.find((v) => v.key === key);
    if (!variable || full) return;
    const color = pointerColors.find((c) => !pointers.some((p) => p.color === c))!;
    onChange({ ...options, pointers: [...pointers, pointerBinding(variable, color, resolveScope)] });
  }

  return (
    <aside className="graph-settings" id={id} aria-label={t("debugGraphSettings")}>
      <div className="graph-settings__heading">
        <strong>{t("debugGraphSettings")}</strong>
        <button type="button" className="graph-settings__reset"
          onClick={() => onChange(available ? defaultGraphOptions :
            { ...defaultGraphOptions, modes: options.modes, graphRange: options.graphRange })}>
          {t("debugGraphDefaults")}
        </button>
        <button type="button" className="ui-icon-button" title={t("close")} aria-label={t("close")} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <ScrollArea orientation="vertical">
        <div className="graph-settings__group">
          <div className="graph-settings__row">
            <strong>{t("debugGraphBinding")}</strong>
            <RangeSelect label={t("debugGraphBinding")} value={options.graphRange} available={available}
              change={(graphRange) => onChange({ ...options, graphRange })} />
          </div>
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
          <input id={id + "-spacing"} aria-label={t("debugGraphSpacing")} type="range" min="35" max="180" step="5"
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
            options={choices.map((choice) => ({
              value: choice.key, label: `${choice.name} = ${choice.vertex} · ${scopeLabel(choice)}`,
            }))} onValueChange={addPointer} />
          {pointers.map((pointer) => {
            const { key, color, range } = pointer;
            const name = bindingName(pointer);
            const vertex = boundVariable(pointer, variables, resolveScope)?.vertex;
            const missing = vertex === undefined || !nodes.includes(vertex);
            const value = vertex === undefined ? t("debugGraphUnavailable") :
              missing ? t("debugGraphUnknownVertex", { id: vertex }) : `→ ${vertex}`;
            const remove = t("debugGraphRemovePointer", { name });
            return (
              <div key={key} className="graph-pointer">
                <ColorPicker label={t("debugGraphSetColor", { name })} value={color}
                  change={(value) => onChange({ ...options,
                    pointers: pointers.map((p) => p.key === key ? { ...p, color: value } : p) })} />
                <code title={name}>{name}</code>
                <span className="graph-pointer__value" title={value} data-missing={missing || undefined}>{value}</span>
                <RangeSelect label={t("debugGraphPointerBinding", { name })} value={range} available={available}
                  change={(range) => onChange({ ...options,
                    pointers: pointers.map((p) => p.key === key ? { ...p, range } : p) })} />
                <button type="button" className="ui-icon-button" aria-label={remove} title={remove}
                  onClick={() => onChange({ ...options, pointers: pointers.filter((p) => p.key !== key) })}>
                  <Icon name="close" size={13} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="graph-settings__group">
          <div className="graph-settings__row">
            <strong>{t("debugGraphStates")}</strong>
            {stateList && <RangeSelect label={t("debugGraphStateBinding")} value={stateList.range} available={available}
              change={(range) => onChange({ ...options, stateList: { ...stateList, range } })} />}
          </div>
          <Select aria-label={t("debugGraphStates")} value={stateList?.key ?? ""}
            disabled={!available || (!stateList && !lists.length)}
            triggerLabel={stateName ?? t("debugGraphChooseStates")}
            options={[{ value: "", label: t("debugGraphNoStates") }, ...stateChoices.map((list) => ({
              value: list.key, label: `${list.name} · ${scopeLabel(list)}`,
            }))]}
            onValueChange={(key) => {
              const list = lists.find((item) => item.key === key);
              onChange({ ...options, stateList: list && stateBinding(list) });
            }} />
          {stateList && <label className="graph-settings__row graph-state-values">
            {t("debugGraphShowStateValues")}
            <input type="checkbox" role="switch" checked={options.showStateValues}
              onChange={(event) => onChange({ ...options, showStateValues: event.currentTarget.checked })} />
          </label>}
          {states && stateColors.size > 0 && <div className="graph-settings__colors">
            {Array.from(stateColors, ([code, color]) => {
              const label = stateLabel(code, states.boolean);
              return <label key={code}>
                <ColorPicker label={t("debugGraphSetColor", { name: `${stateName}[i] = ${label}` })} value={color}
                  change={(value) => onChange({ ...options, stateColors: new Map(options.stateColors).set(code, value) })} />
                <code>{label}</code>
              </label>;
            })}
          </div>}
          {stateError && <p role="status">{t(stateError)}</p>}
          {states && states.values.size < nodes.length &&
            <p role="status">{t("debugGraphMissingStates", { count: nodes.length - states.values.size })}</p>}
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
