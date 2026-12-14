import { invoke, isTauri } from "@tauri-apps/api/core";
import { useLayoutEffect, useState, type MouseEvent, type RefObject } from "react";
import { t } from "../i18n";
import { commandEntries, ContextMenu, type MenuCommands } from "./ContextMenu";
import { registerShortcutScope } from "./keybindings";

export interface ClipboardTarget {
  menuCommands?: MenuCommands;
  focus(): void;
  copy?(): string;
  removeSelection?(): void;
  paste?(text: string): void;
}

export function clipboardCommands(target?: ClipboardTarget) {
  function command(run: () => Promise<void>) {
    return async () => {
      try {
        target?.focus();
        await run();
      } catch {
        window.alert(t("editorClipboardUnavailable"));
      }
    };
  }

  const { copy, removeSelection, paste } = target ?? {};
  return {
    "editor.cut": copy && removeSelection && command(async () => {
      await navigator.clipboard.writeText(copy());
      removeSelection();
    }),
    "editor.copy": copy && command(() => navigator.clipboard.writeText(copy())),
    "editor.paste": paste && command(async () => {
      const text = isTauri()
        ? await invoke<string>("plugin:clipboard-manager|read_text")
        : await navigator.clipboard.readText();
      if (text) paste(text);
    }),
  } satisfies MenuCommands;
}

type TargetProvider = (origin: EventTarget | null, event?: MouseEvent) => ClipboardTarget | undefined;
const providers = new WeakMap<Element, TargetProvider>();

// Resolve the Edit menu's target before its first button takes focus.
export function focusedClipboardTarget() {
  const active = document.activeElement;
  const provider = active && providers.get(active);
  if (provider) return provider(active);
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  for (let node = selection.anchorNode?.parentElement; node; node = node.parentElement) {
    const owner = providers.get(node);
    if (owner) return owner(selection.anchorNode);
  }
}

export function useClipboardMenu(anchor: () => HTMLElement | null, getTarget: TargetProvider,
  output?: RefObject<HTMLElement | null>) {
  const [menu, setMenu] = useState<{ x: number; y: number; target: ClipboardTarget }>();

  useLayoutEffect(() => {
    const element = anchor();
    if (!element) return;
    const area = output?.current;
    providers.set(element, getTarget);
    if (area) providers.set(area, getTarget);
    const unregister = registerShortcutScope(element, "navigation", {
      "navigation.openContextMenu": () => {
        const target = getTarget(element);
        if (!target) return;
        const selection = element.ownerDocument.getSelection();
        const range = selection?.rangeCount && element.contains(selection.anchorNode) ? selection.getRangeAt(0) : null;
        const { left, bottom } = (range ?? element).getBoundingClientRect();
        setMenu({ x: left, y: bottom, target });
      },
    });
    return () => {
      unregister();
      providers.delete(element);
      if (area) providers.delete(area);
    };
  });

  function onContextMenu(event: MouseEvent) {
    const target = getTarget(event.target, event);
    if (!target) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, target });
  }

  return {
    onContextMenu,
    menu: menu && <ContextMenu x={menu.x} y={menu.y} label={t("editMenu")}
      entries={[
        ...commandEntries(menu.target.menuCommands ?? {}),
        ...commandEntries(clipboardCommands(menu.target), menu.target.menuCommands ? "editor.cut" : undefined),
      ]}
      onDismiss={(restore) => {
        setMenu(undefined);
        if (restore) menu.target.focus();
      }} />,
  };
}
