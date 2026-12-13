import { createContext, useContext, useLayoutEffect, useState, type PropsWithChildren } from "react";
import { pythonBuiltins } from "./core/python";

const CoreDocument = createContext<string | undefined>(undefined);
const SetCoreDocument = createContext<(id?: string) => void>(() => {});

export function PythonBuiltinsProvider({ children }: PropsWithChildren) {
  const [documentId, setDocumentId] = useState<string>();
  return <SetCoreDocument value={setDocumentId}>
    <CoreDocument value={documentId}>{children}</CoreDocument>
  </SetCoreDocument>;
}

export function useCoreDocument(documentId?: string) {
  const setDocument = useContext(SetCoreDocument);
  useLayoutEffect(() => {
    setDocument(documentId);
    return () => setDocument(undefined);
  }, [documentId, setDocument]);
}

export function usePythonBuiltins(documentId: string, debuggingCore?: boolean): ReadonlySet<string> | undefined {
  // Starting a core sample switches from the samples panel to the debugger.
  const selected = useContext(CoreDocument) === documentId;
  return (debuggingCore ?? selected) ? pythonBuiltins : undefined;
}
