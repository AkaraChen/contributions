/**
 * Prefix an internal path with Astro's configured BASE_URL (/contributions).
 * Guarantees no bare root-relative "/" links leak into static output.
 */
export function withBase(path: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/+$/, "");
  const clean = path.replace(/^\/+/, "");
  if (!clean) {
    return `${base}/`;
  }
  return `${base}/${clean}`;
}

export function repoUrl(fullName: string): string {
  const [owner, name] = fullName.split("/");
  return withBase(`repos/${owner}/${name}/`);
}

export function dayUrl(date: string): string {
  return withBase(`day/${date}/`);
}
