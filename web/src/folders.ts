/** The last part of a folder path: "clod" for C:\AI\clod. */
export function folderName(cwd: string | null) {
  if (!cwd) return "Unknown folder";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}
