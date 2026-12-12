import { useId, useLayoutEffect, useRef } from "react";
import { t } from "../i18n";
import { ScrollArea } from "../shared/ui/ScrollArea";
import "../shared/ui/fields.css";
import "../shared/ui/floating-surface.css";
import "./terminal-paste.css";

interface Props {
  text: string;
  onChoose(multiline: boolean): void;
  onCancel(): void;
}

export function TerminalPasteDialog({ text, onChoose, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const hint = useId();

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function choose(multiline: boolean) {
    // Restore focus before setting the new caret in the terminal.
    dialog.current?.close();
    onChoose(multiline);
  }

  return (
    <dialog ref={dialog} className="floating-surface terminal-paste" aria-labelledby={title}
      aria-describedby={hint} onCancel={onCancel} onKeyDown={(event) => event.stopPropagation()}>
      <h2 id={title}>{t("terminalPasteTitle")}</h2>
      <p id={hint}>{t("terminalPasteHint")}</p>
      <ScrollArea className="terminal-paste__preview">
        <pre data-selectable>{text}</pre>
      </ScrollArea>
      <div className="terminal-paste__actions">
        <button type="button" className="ui-field" onClick={() => choose(true)}>{t("terminalPasteLines")}</button>
        <button type="button" className="ui-field" onClick={() => choose(false)}>{t("terminalPasteOne")}</button>
      </div>
    </dialog>
  );
}
