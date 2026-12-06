/**
 * Rows-per-page for every paginated admin table. Framework-free so server
 * pages (first render) and API routes (fallback) share the same default as
 * the client dropdown.
 */
export const DEFAULT_PAGE_SIZE = 25;
export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
export const MAX_PAGE_SIZE = 100;

/** Parses ?pageSize= from a request, falling back to the default and clamping. */
export function parsePageSize(raw: string | null, max: number = MAX_PAGE_SIZE): number {
  const value = Number(raw ?? DEFAULT_PAGE_SIZE);
  if (!Number.isFinite(value)) return DEFAULT_PAGE_SIZE;
  return Math.min(max, Math.max(1, Math.floor(value)));
}
