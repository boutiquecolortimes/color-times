"use client";

import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "@/lib/admin/page-size";

export { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS };

const STORAGE_KEY = "admin:pageSize";
const listeners = new Set<() => void>();

function isAllowed(value: number): boolean {
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(value);
}

function readStored(): number {
  try {
    const stored = Number(window.localStorage.getItem(STORAGE_KEY));
    return isAllowed(stored) ? stored : DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Keeps other open tabs in step when the size is changed in one of them.
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Rows-per-page for an admin table. The choice is remembered in this browser
 * and shared by every table, so picking 50 once applies everywhere. The
 * server render (and hydration) always uses the default, matching the
 * server-rendered first page; a saved preference applies right after.
 *
 * Pass the table's setPage so changing the size jumps back to page 1.
 */
export function usePageSize(setPage?: (page: number) => void): [number, (size: number) => void] {
  const pageSize = useSyncExternalStore(subscribe, readStored, () => DEFAULT_PAGE_SIZE);

  const setPageSize = useCallback(
    (size: number) => {
      if (!isAllowed(size)) return;
      try {
        window.localStorage.setItem(STORAGE_KEY, String(size));
      } catch {
        // Storage unavailable — nothing to persist; the listeners below still
        // re-read, which falls back to the default.
      }
      setPage?.(1);
      listeners.forEach((listener) => listener());
    },
    [setPage]
  );

  return [pageSize, setPageSize];
}
