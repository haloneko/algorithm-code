interface PendingWrite {
  timer?: ReturnType<typeof setTimeout>;
  next?: () => Promise<void>;
  running?: Promise<void>;
}

const pending = new Map<string, PendingWrite>();

// Coalesce typing bursts and never start two writes to the same file at once.
export function scheduleWrite(key: string, write: () => Promise<void>) {
  const item = pending.get(key) ?? {};
  pending.set(key, item);
  clearTimeout(item.timer);
  item.next = write;
  item.timer = setTimeout(() => void flushWrite(key), 250);
}

export async function flushWrite(key: string) {
  const item = pending.get(key);
  if (!item) return;
  clearTimeout(item.timer);
  if (item.running) return item.running;
  item.running = (async () => {
    try {
      while (item.next) {
        const write = item.next;
        item.next = undefined;
        await write();
      }
    } finally {
      clearTimeout(item.timer);
      pending.delete(key);
    }
  })();
  return item.running;
}

export async function flushPendingWrites() {
  await Promise.all(Array.from(pending.keys(), flushWrite));
}
