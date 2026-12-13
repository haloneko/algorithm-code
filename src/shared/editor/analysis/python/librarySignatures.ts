// Commas separate parameters. Keep / and * so keyword completion respects
// positional-only and keyword-only arguments, just as it does for project code.
const signatures = new Map(Object.entries({
  print: "*objects, sep=' ', end='\\n', file=None, flush=False",
  input: "prompt='', /",
  len: "obj, /",
  sorted: "iterable, /, *, key=None, reverse=False",
  reversed: "sequence, /",
  enumerate: "iterable, start=0",
  zip: "*iterables, strict=False",
  map: "function, iterable, /, *iterables",
  filter: "function, iterable, /",
  sum: "iterable, /, start=0",
  min: "*args, key=None, default=…",
  max: "*args, key=None, default=…",
  abs: "x, /",
  pow: "base, exp, mod=None",
  divmod: "a, b, /",
  round: "number, ndigits=None",
  all: "iterable, /",
  any: "iterable, /",
  list: "iterable=(), /",
  tuple: "iterable=(), /",
  set: "iterable=(), /",
  dict: "mapping_or_iterable=(), /, **kwargs",
  int: "x=0, /, base=10",
  str: "object=''",
  "list.append": "object, /",
  "list.extend": "iterable, /",
  "list.insert": "index, object, /",
  "list.index": "value, start=0, stop=…, /",
  "list.remove": "value, /",
  "list.pop": "index=-1, /",
  "list.sort": "*, key=None, reverse=False",
  "dict.get": "key, default=None, /",
  "dict.pop": "key, default=…, /",
  "dict.setdefault": "key, default=None, /",
  "set.add": "element, /",
  "set.discard": "element, /",
  "str.split": "sep=None, maxsplit=-1",
  "str.join": "iterable, /",
  "str.replace": "old, new, count=-1, /",
  "str.find": "sub, start=0, end=…, /",
  "collections.deque": "iterable=(), maxlen=None",
  "collections.Counter": "iterable=None, /, **kwargs",
  "collections.defaultdict": "default_factory=None, /, **kwargs",
  "heapq.heappush": "heap, item, /",
  "heapq.heappop": "heap, /",
  "heapq.heapify": "heap, /",
  "heapq.heappushpop": "heap, item, /",
  "heapq.heapreplace": "heap, item, /",
  "heapq.nlargest": "n, iterable, key=None",
  "heapq.nsmallest": "n, iterable, key=None",
  "bisect.bisect_left": "a, x, lo=0, hi=None, *, key=None",
  "bisect.bisect_right": "a, x, lo=0, hi=None, *, key=None",
  "bisect.insort": "a, x, lo=0, hi=None, *, key=None",
  "math.gcd": "*integers",
  "math.lcm": "*integers",
  "math.comb": "n, k, /",
  "math.sqrt": "x, /",
  "math.isqrt": "n, /",
  "itertools.combinations": "iterable, r",
  "itertools.permutations": "iterable, r=None",
  "itertools.product": "*iterables, repeat=1",
  "sys.setrecursionlimit": "limit, /",
  "sys.stdin.readline": "size=-1, /",
}));

export function libraryParameters(path: string, multiple: boolean) {
  const signature = path === "range" ? (multiple ? "start, stop, step=1, /" : "stop, /") : signatures.get(path);
  if (!signature) return;
  const parts = signature.split(", ");
  const slash = parts.indexOf("/");
  let keywordOnly = false;
  return parts.map((text, index) => {
    if (text.startsWith("*")) keywordOnly = true;
    const name = text.match(/^\**(\w+)/)?.[1];
    return {
      text, name, detail: undefined,
      keyword: !!name && index > slash && !text.startsWith("*"),
      positional: !!name && !keywordOnly,
    };
  });
}
