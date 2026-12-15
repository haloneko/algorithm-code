import type { DebugFrame, DebugInlineRow, DebugVariable } from "./localDebug";

interface StepFrame {
  frame: DebugFrame;
  rows: Map<number, DebugInlineRow>;
}

// GDB reports values only at stops. Match frames from the caller outwards,
// since level zero is reassigned every time we enter or leave a function.
export class InlineSteps {
  private stack: StepFrame[] = [];

  constructor(private targets: (line: number) => ReadonlyMap<number, readonly string[]>) {}

  pause(frames: readonly DebugFrame[], variables: readonly DebugVariable[], stepped: boolean) {
    const previous = this.stack;
    const stack = [...frames].reverse();
    let shared = true;
    this.stack = stack.map((frame, depth) => {
      const old = previous[depth];
      shared = shared && old?.frame.name === frame.name &&
        (!depth || previous[depth - 1].frame.line === stack[depth - 1].line);
      return { frame, rows: shared ? old.rows : new Map<number, DebugInlineRow>() };
    });
    const top = this.stack.at(-1);
    const from = previous[this.stack.length - 1]?.frame.line;
    if (!top) return;
    if (shared && stepped && from && from !== top.frame.line) {
      this.record(top, from, this.targets(from).get(from) ?? [], variables);
    } else if (!stepped || !shared) {
      this.seed(top, variables);
    }
    return [...top.rows.values()];
  }

  inspect(id: number, variables: readonly DebugVariable[]) {
    const frame = this.stack.find(item => item.frame.id === id);
    if (frame && !frame.rows.size) this.seed(frame, variables);
    return frame && [...frame.rows.values()];
  }

  // At the first stop or after continue, keep the declaration preview only
  // when the name has one possible assignment site before this stop.
  private seed(frame: StepFrame, variables: readonly DebugVariable[]) {
    const sites = new Map<string, number>();
    const targets = this.targets(frame.frame.line);
    for (const [line, names] of targets) {
      if (line >= frame.frame.line) break;
      for (const name of names) sites.set(name, sites.has(name) ? 0 : line);
    }
    for (const [line, names] of targets) {
      if (line >= frame.frame.line) break;
      if (!frame.rows.has(line)) this.record(frame, line, names.filter(name => sites.get(name) === line), variables);
    }
  }

  private record(frame: StepFrame, line: number, names: readonly string[], variables: readonly DebugVariable[]) {
    const values = names.flatMap(name => {
      const v = variables.find(v => v.name === name && !v.group && v.nextReference == null);
      return v ? [{ name, type: v.type, value: v.value.slice(0, 80) }] : [];
    });
    if (!values.length) return;
    frame.rows.delete(line);
    frame.rows.set(line, { line, variables: values });
    if (frame.rows.size > 256) frame.rows.delete(frame.rows.keys().next().value!);
  }
}
