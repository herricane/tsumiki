// Local snapshot for instant first paint: the last progress state this
// browser saw, rendered immediately on entry while /api/state refreshes
// in the background (stale-while-revalidate). Also remembers which
// account was signed in, so the auth gate can render optimistically
// instead of serializing /api/auth/me -> /api/state behind a spinner.
//
// Ownership (audit B4): identity is {email, userId, sessionEpoch} as
// issued by the server (/api/auth/me). A snapshot is only loaded for
// the same userId, and only saved when the response's owner matches
// the identity captured when the request started — a slow response
// for account A can never be persisted as account B's snapshot when
// another tab switches accounts mid-flight.

import type { ProgressState } from "./types";

const IDENTITY_KEY = "tsumiki:auth-identity";
const EMAIL_KEY = "tsumiki:auth-email"; // legacy, read for migration
const SNAPSHOT_KEY = "tsumiki:progress-snapshot";
const CATALOG_KEY = "tsumiki:catalog-synced";

export interface AuthIdentity {
  email: string;
  userId: string | null;
  sessionEpoch: string | null;
}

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

export function authIdentity(): AuthIdentity | null {
  const raw = read(IDENTITY_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<AuthIdentity>;
      if (parsed.email) {
        return {
          email: parsed.email,
          userId: parsed.userId ?? null,
          sessionEpoch: parsed.sessionEpoch ?? null,
        };
      }
    } catch {
      /* fall through to legacy */
    }
  }
  const email = read(EMAIL_KEY);
  return email ? { email, userId: null, sessionEpoch: null } : null;
}

export function rememberedEmail(): string | null {
  return authIdentity()?.email ?? null;
}

/** Record the signed-in account; a different account drops old data. */
export function rememberAuth(
  email: string,
  userId?: string | null,
  sessionEpoch?: string | null,
): void {
  const normalized = email.trim().toLowerCase();
  const prev = authIdentity();
  const next: AuthIdentity = {
    email: normalized,
    userId: userId ?? prev?.userId ?? null,
    sessionEpoch: sessionEpoch ?? prev?.sessionEpoch ?? null,
  };
  const accountChanged =
    prev !== null &&
    (prev.email !== normalized ||
      (prev.userId !== null && next.userId !== null && prev.userId !== next.userId));
  if (accountChanged) {
    write(SNAPSHOT_KEY, null);
    write(CATALOG_KEY, null);
  }
  write(IDENTITY_KEY, JSON.stringify(next));
  write(EMAIL_KEY, normalized);
}

export function forgetAuth(): void {
  write(IDENTITY_KEY, null);
  write(EMAIL_KEY, null);
  write(SNAPSHOT_KEY, null);
  write(CATALOG_KEY, null);
}

export function clearSnapshot(): void {
  write(SNAPSHOT_KEY, null);
  write(CATALOG_KEY, null);
}

export function loadSnapshot(): { data: ProgressState; at: number } | null {
  const identity = authIdentity();
  const raw = read(SNAPSHOT_KEY);
  if (!identity || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      email?: string;
      userId?: string | null;
      sessionEpoch?: string | null;
      at?: number;
      data?: ProgressState;
    };
    if (
      parsed.email !== identity.email ||
      // Snapshots saved before userId+epoch tagging, for another
      // account, or under a previous session epoch (re-login /
      // logout-all) are not trusted for first paint.
      !parsed.userId ||
      parsed.userId !== identity.userId ||
      !parsed.sessionEpoch ||
      parsed.sessionEpoch !== identity.sessionEpoch ||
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

/**
 * Persist a state response only if it still belongs to the identity
 * that requested it. Returns false when the account/session changed
 * while the request was in flight (caller must discard the data).
 */
export function saveSnapshot(
  data: ProgressState,
  requestedBy: AuthIdentity | null,
): boolean {
  const current = authIdentity();
  const owner = data.owner;
  if (!current || !requestedBy || !owner) return false;
  if (
    owner.userId !== requestedBy.userId ||
    owner.sessionEpoch !== requestedBy.sessionEpoch ||
    current.userId !== requestedBy.userId ||
    current.sessionEpoch !== requestedBy.sessionEpoch
  ) {
    return false;
  }
  write(
    SNAPSHOT_KEY,
    JSON.stringify({
      email: current.email,
      userId: current.userId,
      sessionEpoch: current.sessionEpoch,
      at: Date.now(),
      data,
    }),
  );
  return true;
}

/** Hash of the KP catalog last synced to the server for this account. */
export function catalogSyncedHash(): string | null {
  const identity = authIdentity();
  const raw = read(CATALOG_KEY);
  if (!identity?.userId || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as { userId?: string; sessionEpoch?: string; hash?: string };
    return parsed.userId === identity.userId &&
      parsed.sessionEpoch === identity.sessionEpoch && parsed.hash
      ? parsed.hash
      : null;
  } catch {
    return null;
  }
}

export function markCatalogSynced(
  hash: string,
  requestedBy: AuthIdentity | null,
): void {
  const current = authIdentity();
  if (!current?.userId || !requestedBy) return;
  if (
    current.userId !== requestedBy.userId ||
    current.sessionEpoch !== requestedBy.sessionEpoch
  ) {
    return;
  }
  write(CATALOG_KEY, JSON.stringify({ userId: current.userId, sessionEpoch: current.sessionEpoch, hash }));
}

/** True when another tab signed in/out as a different account. */
export function identityChangedElsewhere(event: StorageEvent): boolean {
  if (event.key !== IDENTITY_KEY) return false;
  // Same-account epoch refreshes from another tab are not a switch.
  const current = authIdentity();
  if (!event.newValue) return current !== null;
  try {
    const next = JSON.parse(event.newValue) as Partial<AuthIdentity>;
    return next.userId !== current?.userId || next.email !== current?.email;
  } catch {
    return true;
  }
}
