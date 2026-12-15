export type FileShellAction = "copy" | "cut" | "paste" | "reveal";

export function fileClipboardCommands(root: boolean, run: (action: FileShellAction) => void,
  menu?: { isDirectory: boolean; busy: boolean; canPaste: boolean }) {
  return {
    ...(!root && {
      "editor.cut": menu?.busy ? undefined : () => run("cut"),
      "editor.copy": menu?.busy ? undefined : () => run("copy"),
    }),
    // Only directories have Paste in the menu. Ctrl+V also works on a file's parent.
    ...((!menu || menu.isDirectory) && {
      "editor.paste": menu && (menu.busy || !menu.canPaste) ? undefined : () => run("paste"),
    }),
  };
}

// A shortcut can arrive while the selected file is opening, the clipboard is
// being written or the previous paste is still choosing a destination name.
export function createFileTreeQueue(setBusy: (busy: boolean) => void) {
  let tail: Promise<unknown> | undefined;
  return {
    get pending() { return tail !== undefined; },
    async run<T>(action: () => Promise<T>): Promise<T> {
      if (!tail) setBusy(true);
      // If a copy fails, don't run a queued paste with the old clipboard.
      const next = (tail ?? Promise.resolve()).then(action);
      tail = next;
      try {
        return await next;
      } finally {
        if (tail === next) {
          tail = undefined;
          setBusy(false);
        }
      }
    },
  };
}
