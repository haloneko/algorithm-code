interface PendingWrite {
  timer?: ReturnType<typeof setTimeout>;
  next?: () => Promise<void>;
  running?: Promise<void>;
}

const pending = new Map<string, PendingWrite>();

// Coalesce typing bursts and never start two writes to the same file at once.
export function scheduleWrite(key: string, write: () => Promise<void>, interval?: number) {
  const item = pending.get(key) ?? {};
  pending.set(key, item);
  item.next = write;
  // Workspace changes share a fixed window. Sample edits still debounce on input.
  if (interval !== undefined && item.timer !== undefined) return;
  clearTimeout(item.timer);
  item.timer = setTimeout(() => {
    item.timer = undefined;
    void runWrite(key, item);
  }, interval ?? 250);
}

async function runWrite(key: string, item: PendingWrite) {
  if (item.running) return item.running;
  const first = item.next;
  item.next = undefined;
  item.running = Promise.resolve().then(async () => {
    try {
      await first?.();
      while (item.next && item.timer === undefined) {
        const write = item.next;
        item.next = undefined;
        await write();
      }
    } finally {
      item.running = undefined;
      if (!item.next) pending.delete(key);
    }
  });
  return item.running;
}

export async function flushWrite(key: string) {
  const item = pending.get(key);
  if (!item) return;
  do {
    clearTimeout(item.timer);
    item.timer = undefined;
    await runWrite(key, item);
  } while (item.next);
}

export async function flushPendingWrites() {
  await Promise.all(Array.from(pending.keys(), flushWrite));
}
