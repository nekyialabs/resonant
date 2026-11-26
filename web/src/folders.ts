/** The last part of a folder path: "clod" for C:\AI\clod. */
export function folderName(cwd: string | null) {
  if (!cwd) return "Unknown folder";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

/** Two letters for a folder's badge: "RN" for rose-notes, "CL" for clod. */
export function monogram(cwd: string | null) {
  const name = folderName(cwd).replace(/[^\p{L}\p{N}\s._-]/gu, "");
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase() || "?";
}
