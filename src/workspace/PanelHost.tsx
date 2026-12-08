import { useImperativeHandle, useLayoutEffect, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

interface PanelHostProps {
  parentId: string;
  className: string;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

// A tab has one portal host for its lifetime. Moving the host keeps editors and scrollports mounted.
export function PanelHost({ parentId, className, children, ref }: PanelHostProps) {
  const [host] = useState(() => document.createElement("div"));
  useImperativeHandle(ref, () => host, [host]);

  useLayoutEffect(() => { host.className = className; }, [host, className]);

  useLayoutEffect(() => {
    const parent = host.ownerDocument.getElementById(parentId);
    if (!parent || parent === host.parentElement) return;
    if (host.isConnected && "moveBefore" in parent && typeof parent.moveBefore === "function") parent.moveBefore(host, null);
    else parent.appendChild(host);
  }, [host, parentId]);

  useLayoutEffect(() => () => host.remove(), [host]);

  return createPortal(children, host);
}
