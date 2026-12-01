/** Cross-platform path helpers safe for both POSIX (/) and Windows (\) paths in browser UI. */

export function pathSegments(filePath: string): string[] {
  return filePath.split(/[\\/]+/).filter(Boolean);
}

export function baseName(filePath: string): string {
  const segs = pathSegments(filePath);
  return segs[segs.length - 1] || filePath;
}

export function parentTrail(filePath: string, depth = 2): string {
  const segs = pathSegments(filePath);
  if (segs.length <= 1) return '';
  return segs.slice(Math.max(0, segs.length - 1 - depth), segs.length - 1).join('/');
}

export function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  return `file://${encodeURI(normalized.startsWith('/') ? normalized : `/${normalized}`)}`;
}
