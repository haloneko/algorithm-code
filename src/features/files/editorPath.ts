function displayPath(path: string) {
  // Native Windows paths may include the extended-length prefix.
  return path.replace(/^\\\\\?\\UNC\\/i, "//").replace(/^\\\\\?\\/, "").replaceAll("\\", "/");
}

export function editorPath(path: string | undefined, name: string, folderPath?: string) {
  if (!path) return name;
  const fullPath = displayPath(path);
  if (!folderPath) return fullPath;

  const root = `${displayPath(folderPath).replace(/\/+$/, "")}/`;
  const windowsPath = /^[a-z]:\//i.test(fullPath) || fullPath.startsWith("//");
  const withinFolder = windowsPath
    ? fullPath.toLowerCase().startsWith(root.toLowerCase())
    : fullPath.startsWith(root);
  return withinFolder ? fullPath.slice(root.length) : fullPath;
}
