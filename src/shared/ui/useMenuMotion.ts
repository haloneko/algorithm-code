import { useCallback, type RefObject } from "react";

// A portal is removed as soon as its owner dismisses it. Only its inert visual
// copy finishes the close, so focus and pointer input return immediately.
export function useMenuMotion(ref: RefObject<HTMLDivElement | null>) {
  return useCallback((element: HTMLDivElement | null) => {
    ref.current = element;
    if (!element) return;
    const doc = element.ownerDocument;
    doc.querySelector(".menu-surface[inert]")?.remove();

    return () => {
      ref.current = null;
      if (!element.isConnected || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const { opacity, transform } = getComputedStyle(element);
      const scrollTop = element.firstElementChild?.scrollTop ?? 0;

      queueMicrotask(() => {
        // Skip StrictMode ref replays and menus immediately replaced by another.
        if (element.isConnected || doc.querySelector(".menu-surface")) return;
        const closing = element.cloneNode(true) as HTMLDivElement;
        closing.inert = true;
        closing.setAttribute("aria-hidden", "true");
        closing.removeAttribute("role");
        closing.removeAttribute("id");
        closing.querySelectorAll("[id]").forEach(item => item.removeAttribute("id"));
        closing.style.opacity = opacity;
        closing.style.transform = transform;
        doc.body.append(closing);
        if (closing.firstElementChild) closing.firstElementChild.scrollTop = scrollTop;

        const remove = () => closing.remove();
        const animation = closing.getAnimations()[0];
        if (animation) animation.finished.then(remove, remove);
        else remove();
      });
    };
  }, [ref]);
}
