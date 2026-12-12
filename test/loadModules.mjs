import { createServer } from "vite";

// Resolve TypeScript imports and Vite assets without opening an HTTP port.
export async function loadModules(...paths) {
  const server = await createServer({
    configFile: false, server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  try {
    return await Promise.all(paths.map((path) => server.ssrLoadModule(path)));
  } finally {
    await server.close();
  }
}
