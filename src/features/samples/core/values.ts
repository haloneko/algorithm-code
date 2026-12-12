// Accept Python's literal spellings without evaluating input or changing quoted strings.
export function literal(text: string) {
  const json = text.trim().replace(/"(?:[^"\\]|\\.)*"|\b(?:True|False|None)\b/g,
    (token) => token.startsWith('"') ? token : token === "None" ? "null" : token.toLowerCase());
  const value: unknown = JSON.parse(json, (_key, item, context?: { source: string }) => {
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new RangeError();
      if (Number.isInteger(item) && !Number.isSafeInteger(item) && context && /^-?\d+$/.test(context.source)) {
        return BigInt(context.source);
      }
    }
    if (item && typeof item === "object" && !Array.isArray(item)) throw new TypeError();
    return item;
  });
  return { json, value };
}

function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((item, i) => equal(item, right[i]));
}

export function compareReturn(actual: string, expected: string) {
  if (!expected.trim()) return "success";
  let wanted: unknown;
  try {
    wanted = literal(expected).value;
  } catch {
    return "invalidExpected";
  }
  try {
    return equal(literal(actual).value, wanted) ? "passed" : "wrong";
  } catch {
    return "wrong";
  }
}

export function splitReturn(stdout: string, marker: string) {
  const index = stdout.lastIndexOf("\n" + marker);
  if (index < 0) return;
  const end = stdout[index - 1] === "\r" ? index - 1 : index;
  return { stdout: stdout.slice(0, end), returnValue: stdout.slice(index + 1 + marker.length).trim() };
}
