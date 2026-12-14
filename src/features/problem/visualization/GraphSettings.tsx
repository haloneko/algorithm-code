import { t, type MessageKey } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Select, Switch } from "../../../shared/ui/Fields";
import type { BindingRange, ResolveScope } from "../debugScopes";
import type { GraphEdgeMode, GraphFormat } from "./graphData";
import { bindingName, boundVariable, defaultGraphOptions, indexBinding, pointerBinding, pointerColors, stateBinding, stateLabel,
  type GraphOptions, type ArrayOptions, type PointerVariable,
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
  grid?: string[][];
  pathError?: MessageKey;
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

function SequenceSettings({ options, onChange, available, variables, lists, resolveScope, format, pathError }: Pick<GraphSettingsProps,
  "options" | "onChange" | "available" | "variables" | "lists" | "resolveScope" | "format" | "pathError">) {
  const array = options.array;
  const patch = (fields: Partial<ArrayOptions>) => onChange({ ...options, array: { ...array, ...fields } });

  const grid = options.grid;
  const updateGrid = (fields: Partial<typeof grid>) => onChange({ ...options, grid: { ...grid, ...fields } });

  function binding(field: "left" | "right" | "auxiliary" | "length" | "row" | "column" | "path", label: string) {
    const selected = field === "row" || field === "column" || field === "path" ? grid[field] : array[field];
    const choices = field === "auxiliary" || field === "path" ? lists : variables;
    const change = (value: typeof selected) => {
      if (field === "row" || field === "column" || field === "path") updateGrid({ [field]: value });
      else patch({ [field]: value, ...(field === "auxiliary" && value?.key !== selected?.key ? { length: undefined } : {}) });
    };
    const current = selected && boundVariable<PointerVariable | StateVariable>(selected, choices, resolveScope);
    return <>
      <div className="graph-settings__row">
        <span>{label}</span>
        {selected && <RangeSelect label={t("debugArrayRange", { name: label })} value={selected.range}
          available={available} change={range => change({ ...selected, range })} />}
      </div>
      <Select value={selected?.key ?? ""} aria-label={label} disabled={!available}
        triggerLabel={selected ? bindingName(selected) + (current ? "vertex" in current ? " = " + current.vertex : ""
          : " · " + t("debugGraphUnavailable")) : t("debugGraphNoStates")}
        options={[{ value: "", label: t("debugGraphNoStates") }, ...choices.map(choice => ({
          value: choice.key, label: choice.name + ("vertex" in choice ? " = " + choice.vertex : "") + " · " + scopeLabel(choice),
        }))]}
        onValueChange={key => {
          const choice = choices.find(v => v.key === key);
          change(choice && ("vertex" in choice ? indexBinding(choice, resolveScope) : stateBinding(choice)));
        }} />
    </>;
  }
  if (format === "grid") return <>
    <div className="graph-settings__group">
      <label className="graph-settings__row">{t("debugGridHeat")}
        <Switch checked={grid.heat} onChange={e => updateGrid({ heat: e.target.checked })} />
      </label>
      <label className="graph-settings__row">{t("debugGridChanges")}
        <Switch checked={grid.changes} onChange={e => updateGrid({ changes: e.target.checked })} />
      </label>
    </div>
    <div className="graph-settings__group">
      <strong>{t("debugGridCursor")}</strong>
      {binding("row", t("debugGridRow"))}
      {binding("column", t("debugGridColumn"))}
    </div>
    <div className="graph-settings__group">
      {binding("path", t("debugGridPath"))}
      {pathError && <p role="status">{t(pathError)}</p>}
    </div>
  </>;
  return <>
    <div className="graph-settings__group">
      <strong>{t("debugArrayWindow")}</strong>
      {binding("left", t("debugArrayLeft"))}
      {binding("right", t("debugArrayRight"))}
      <label className="graph-settings__row">{t("debugArrayExclusive")}
        <Switch checked={array.exclusive} onChange={e => patch({ exclusive: e.target.checked })} />
      </label>
    </div>
    <div className="graph-settings__group">
      <Select<ArrayOptions["structure"]> aria-label={t("debugArrayStructure")} value={array.structure}
        options={[{ value: "stack", label: t("debugArrayStack") }, { value: "queue", label: t("debugArrayQueue") }]}
        onValueChange={structure => patch({ structure })} />
      {binding("auxiliary", t("debugArraySource"))}
      {array.auxiliary && <>
        <label className="graph-settings__row">{t("debugArrayIndices")}
          <Switch checked={array.indices} onChange={e => patch({ indices: e.target.checked })} />
        </label>
        {binding("length", t("debugArrayLength"))}
      </>}
    </div>
  </>;
}

export function GraphSettings({ id, format, grid, pathError, options, available, nodes, colors, variables, lists, states, stateColors, stateError, globalsFailed, resolveScope,
  onChange, onClose }: GraphSettingsProps) {
  const mode = options.modes[format] ?? "distance";
  const { pointers, spacing } = options;
  const isGrid = format === "grid";
  const stateList = isGrid ? options.grid.vis : options.stateList;
  const stateCount = grid ? grid.reduce((n, row) => n + row.length, 0) : nodes.length;
  const setStateList = (value: typeof stateList) => onChange(isGrid
    ? { ...options, grid: { ...options.grid, vis: value } } : { ...options, stateList: value });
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
          {format !== "array" && !isGrid && <>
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
          </>}
        </div>
        {(format === "array" || isGrid) && <SequenceSettings format={format} pathError={pathError} options={options} onChange={onChange} available={available}
          variables={variables} lists={lists} resolveScope={resolveScope} />}
        {!isGrid && <div className="graph-settings__group">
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
              missing ? t(format === "array" || isGrid ? "debugArrayOutside" : "debugGraphUnknownVertex", { id: vertex }) : `→ ${vertex}`;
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
        </div>}
        <div className="graph-settings__group">
          <div className="graph-settings__row">
            <strong>{t(format === "array" || isGrid ? "debugArrayStates" : "debugGraphStates")}</strong>
            {stateList && <RangeSelect label={t(isGrid ? "debugGridStateScope" : "debugGraphStateBinding")} value={stateList.range} available={available}
              change={(range) => setStateList({ ...stateList, range })} />}
          </div>
          <Select aria-label={t(format === "array" || isGrid ? "debugArrayStates" : "debugGraphStates")} value={stateList?.key ?? ""}
            disabled={!available || (!stateList && !lists.length)}
            triggerLabel={stateName ?? t("debugGraphChooseStates")}
            options={[{ value: "", label: t("debugGraphNoStates") }, ...stateChoices.map((list) => ({
              value: list.key, label: `${list.name} · ${scopeLabel(list)}`,
            }))]}
            onValueChange={(key) => {
              const list = lists.find((item) => item.key === key);
              setStateList(list && stateBinding(list));
            }} />
          {stateList && <label className="graph-settings__row graph-state-values">
            {t("debugGraphShowStateValues")}
            <Switch checked={options.showStateValues}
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
          {states && states.values.size < stateCount &&
            <p role="status">{t(format === "array" || isGrid ? "debugArrayMissingStates" : "debugGraphMissingStates", { count: stateCount - states.values.size })}</p>}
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
