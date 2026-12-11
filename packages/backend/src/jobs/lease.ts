// Cross-process leases: one holder at a time, expiring so a crashed holder cannot block forever.
import { type Store, writeTx } from "../db/open.js";

/** Takes the lease when it is free, expired or already held by `holder`. */
export function acquireLease(
  store: Store,
  name: string,
  holder: string,
  ttlMs: number,
  now: Date = new Date(),
): boolean {
  const nowIso = now.toISOString();
  const expires = new Date(now.getTime() + ttlMs).toISOString();
  return writeTx(store, () => {
    const result = store.db
      .prepare(
        `insert into lease (name, holder, expires_at) values (?, ?, ?)
         on conflict(name) do update set holder = excluded.holder, expires_at = excluded.expires_at
         where lease.holder = excluded.holder or lease.expires_at <= ?`,
      )
      .run(name, holder, expires, nowIso);
    return result.changes === 1;
  });
}

/** Extends the lease. False when `holder` no longer holds it. */
export function renewLease(
  store: Store,
  name: string,
  holder: string,
  ttlMs: number,
  now: Date = new Date(),
): boolean {
  const expires = new Date(now.getTime() + ttlMs).toISOString();
  return writeTx(
    store,
    () =>
      store.db
        .prepare("update lease set expires_at = ? where name = ? and holder = ?")
        .run(expires, name, holder).changes === 1,
  );
}

/** Gives the lease up. Does nothing when `holder` does not hold it. */
export function releaseLease(store: Store, name: string, holder: string): void {
  writeTx(store, () => {
    store.db.prepare("delete from lease where name = ? and holder = ?").run(name, holder);
  });
}

/** Who holds the lease and until when, if anyone does. */
export function readLease(
  store: Store,
  name: string,
): { holder: string; expiresAt: string } | undefined {
  const row = store.db.prepare("select holder, expires_at from lease where name = ?").get(name) as
    | { holder: string; expires_at: string }
    | undefined;
  return row ? { holder: row.holder, expiresAt: row.expires_at } : undefined;
}

/**
 * Is the process that took the lease still running? A holder starts with its pid (`<pid>-<id>`).
 * False when that process is gone; undefined when the holder names no pid.
 */
export function holderAlive(holder: string): boolean | undefined {
  const match = /^(\d+)-/.exec(holder);
  if (!match) return undefined;
  try {
    process.kill(Number(match[1]), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // EPERM: it exists, it just isn't ours
  }
}
