export type DebugInputSource = { kind: "sample"; sampleId: number } | { kind: "terminal" };

const lastDebugSources = new Map<string, DebugInputSource>();

export function getLastDebugSource(suiteId: string) {
  return lastDebugSources.get(suiteId);
}

export function rememberDebugSource(suiteId: string, source: DebugInputSource) {
  lastDebugSources.set(suiteId, source);
}
