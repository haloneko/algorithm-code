import { createContext, useContext, useLayoutEffect, useState, type PropsWithChildren } from "react";
import { pythonBuiltins } from "./core/python";
import runner from "./core/cppRunner.cpp?raw";
import { SampleFilesProvider } from "./sampleFiles";

const environment = {
  pythonBuiltins,
  cppPrefix: runner.split("namespace core_runner")[0].replace(/\r\n/g, "\n"),
};

const CoreDocument = createContext<string | undefined>(undefined);
const SetCoreDocument = createContext<(id?: string) => void>(() => {});

export function CoreEnvironmentProvider({ children }: PropsWithChildren) {
  const [documentId, setDocumentId] = useState<string>();
  return <SampleFilesProvider>
    <SetCoreDocument value={setDocumentId}>
      <CoreDocument value={documentId}>{children}</CoreDocument>
    </SetCoreDocument>
  </SampleFilesProvider>;
}

export function useCoreDocument(documentId?: string) {
  const setDocument = useContext(SetCoreDocument);
  useLayoutEffect(() => {
    setDocument(documentId);
  }, [documentId, setDocument]);
}

export function useCoreEnvironment(documentId: string, debuggingCore?: boolean) {
  // Starting a core sample switches from the samples panel to the debugger.
  const selected = useContext(CoreDocument) === documentId;
  return (debuggingCore ?? selected) ? environment : undefined;
}
