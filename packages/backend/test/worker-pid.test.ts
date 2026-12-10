// The host ends the worker before an update installs: liveWorkerPid reads its process id from the lease.
import { describe, expect, it } from "vitest";
import { acquireLease } from "../src/jobs/lease.js";
import { liveWorkerPid } from "../src/jobs/state.js";
import { freshStore } from "./helpers.js";

describe("liveWorkerPid", () => {
  it("is null when no worker holds the lease", () => {
    const store = freshStore();
    expect(liveWorkerPid(store.db)).toBeNull();
    store.close();
  });

  it("is the pid at the front of the holder of an unexpired lease", () => {
    const store = freshStore();
    const now = new Date("2026-12-10T10:00:00.000Z");
    acquireLease(store, "worker", "4321-0b6c3f2e-uuid", 60_000, now);
    expect(liveWorkerPid(store.db, now)).toBe(4321);
    store.close();
  });

  it("is null once the lease has expired: that pid may be gone or reused", () => {
    const store = freshStore();
    const now = new Date("2026-12-10T10:00:00.000Z");
    acquireLease(store, "worker", "4321-uuid", 60_000, now);
    expect(liveWorkerPid(store.db, new Date(now.getTime() + 61_000))).toBeNull();
    store.close();
  });

  it("is null for a holder that doesn't start with a pid, and ignores other leases", () => {
    const store = freshStore();
    const now = new Date("2026-12-10T10:00:00.000Z");
    acquireLease(store, "worker", "test-holder", 60_000, now);
    acquireLease(store, "sweep", "99-uuid", 60_000, now);
    expect(liveWorkerPid(store.db, now)).toBeNull();
    store.close();
  });
});
