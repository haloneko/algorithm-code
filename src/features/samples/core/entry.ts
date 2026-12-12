export interface CoreParameter {
  name: string;
  type?: string;
  optional?: boolean;
}

export interface CoreEntry {
  name: string;
  owner?: string;
  parameters: CoreParameter[];
  called: boolean;
  line: number;
}

export function qualified(name: string, owner?: string) {
  return owner ? owner + "." + name : name;
}

export function entryChoices(entries: CoreEntry[]) {
  const names = entries.map(({ name, owner }) => qualified(name, owner));
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return entries.map((entry, index) => {
    const name = names[index];
    const label = counts.get(name) === 1 ? name : name + "(" + entry.parameters.map((param) => param.type).join(", ") + ")";
    return { ...entry, label, value: label };
  });
}

export function defaultEntry<T extends CoreEntry>(entries: T[]): T | undefined {
  const uncalled = entries.filter((entry) => !entry.called);
  const candidates = uncalled.length ? uncalled : entries;
  return candidates.find((entry) => entry.owner === "Solution") ?? candidates[0];
}
