/** Returns true when a reported server version is strictly older than 0.4.0. */
export function isServerVersionUnsupported(serverVersion?: string | null): boolean {
  if (!serverVersion) return false;
  const cleaned = serverVersion.trim().replace(/^v/i, "").split(/[+-]/)[0];
  const parts = cleaned.split(".");
  if (parts.length < 2) return false;
  const major = Number.parseInt(parts[0], 10);
  const minor = Number.parseInt(parts[1], 10);
  if (Number.isNaN(major) || Number.isNaN(minor)) return false;
  return major === 0 && minor < 4;
}
