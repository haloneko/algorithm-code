import { ScrollArea } from "../../shared/ui/ScrollArea";
import { editorPath } from "./editorPath";

export function EditorPathBar({ path, name, folderPath }: {
  path?: string;
  name: string;
  folderPath?: string;
}) {
  const location = editorPath(path, name, folderPath);
  const segments = location.split("/").filter(Boolean);
  if (location.startsWith("//")) segments[0] = `//${segments[0]}`;
  else if (location.startsWith("/")) segments.unshift("/");

  return <nav className="file-editor-path" aria-label={location}>
    <ScrollArea className="file-editor-path__scroll" orientation="horizontal" focusScrollbar>
      <ol className="file-editor-path__crumbs" data-selectable>
        {segments.map((segment, index) => <li className="file-editor-path__crumb" key={index}
          aria-current={index === segments.length - 1 ? "location" : undefined}>
          {index > 0 && <span className="file-editor-path__separator" aria-hidden="true" />}
          <span>{segment}</span>
        </li>)}
      </ol>
    </ScrollArea>
  </nav>;
}
