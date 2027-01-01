// Local snapshot for instant first paint: the last progress state this
// browser saw, rendered immediately on entry while /api/state refreshes
// in the background (stale-while-revalidate). Also remembers which
// account was signed in, so the auth gate can render optimistically
// instead of serializing /api/auth/me -> /api/state behind a spinner.
// Everything is keyed by email and wiped on logout / account switch.

import type { ProgressState } from "./types";

const EMAIL_KEY = "tsumiki:auth-email";
const SNAPSHOT_KEY = "tsumiki:progress-snapshot";
const CATALOG_KEY = "tsumiki:catalog-synced";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private mode / quota: snapshot is an optimization, never required.
  }
}

export function rememberedEmail(): string | null {
  return read(EMAIL_KEY);
}

/** Record the signed-in account; a different account drops the old data. */
export function rememberAuth(email: string): void {
  const normalized = email.trim().toLowerCase();
  if (read(EMAIL_KEY) !== normalized) {
    write(SNAPSHOT_KEY, null);
    write(CATALOG_KEY, null);
  }
  write(EMAIL_KEY, normalized);
}

export function forgetAuth(): void {
  write(EMAIL_KEY, null);
  write(SNAPSHOT_KEY, null);
  write(CATALOG_KEY, null);
}

export function clearSnapshot(): void {
  write(SNAPSHOT_KEY, null);
  write(CATALOG_KEY, null);
}

export function loadSnapshot(): { data: ProgressState; at: number } | null {
  const email = read(EMAIL_KEY);
  const raw = read(SNAPSHOT_KEY);
  if (!email || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      email?: string;
      at?: number;
      data?: ProgressState;
    };
    if (
      parsed.email !== email ||
      typeof parsed.at !== "number" ||
      !parsed.data ||
      typeof parsed.data.xp !== "number" ||
      !Array.isArray(parsed.data.lessons) ||
      !parsed.data.knowledge
    ) {
      return null;
    }
    return { data: parsed.data, at: parsed.at };
  } catch {
    return null;
  }
}

export function saveSnapshot(data: ProgressState): void {
  const email = read(EMAIL_KEY);
  if (!email) return;
  write(SNAPSHOT_KEY, JSON.stringify({ email, at: Date.now(), data }));
}

/** Hash of the KP catalog last synced to the server for this account. */
export function catalogSyncedHash(): string | null {
  const email = read(EMAIL_KEY);
  const raw = read(CATALOG_KEY);
  if (!email || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as { email?: string; hash?: string };
    return parsed.email === email && parsed.hash ? parsed.hash : null;
  } catch {
    return null;
  }
}

export function markCatalogSynced(hash: string): void {
  const email = read(EMAIL_KEY);
  if (!email) return;
  write(CATALOG_KEY, JSON.stringify({ email, hash }));
}
