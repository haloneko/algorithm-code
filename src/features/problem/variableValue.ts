export function valueKind(type: string, value: string) {
  if (/^(?:str|bytes|string|std::.*string)\b/.test(type) || /^["']/.test(value)) return "string";
  if (/^(?:bool|NoneType)$/.test(type) || /^(?:True|False|None|true|false|nullptr)$/.test(value)) return "literal";
  if (/^[+-]?(?:\d[\d.eE+-]*|0x[\da-f]+)$/i.test(value)) return "number";
  return undefined;
}
