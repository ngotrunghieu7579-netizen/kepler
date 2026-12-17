import { afterEach, expect, it, vi } from "vitest";
import { pullStatus } from "../src/ops-app-only/handoff-pulls.js";
import { cachedPull, parsePullRef } from "../src/references/pull-cache.js";
import { freshStore } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());
const HEAD = "a".repeat(40);

it("parses both PR reference forms", () => {
  expect(parsePullRef("https://github.com/acme/app/pull/36")).toEqual({
    repo: "acme/app",
    number: "36",
    href: "https://github.com/acme/app/pull/36",
  });
  expect(parsePullRef("acme/app#36")?.number).toBe("36");
  expect(parsePullRef("https://gitlab.com/acme/app/-/merge_requests/3")).toBeNull();
});

it("keeps the head commit in the cache, readable without the network", async () => {
  const store = freshStore();
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          state: "open",
          merged: false,
          draft: false,
          title: "Add trace",
          head: { sha: HEAD },
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", fetch);
  expect(await pullStatus(store, { repo: "acme/app", number: "36" })).toMatchObject({
    state: "open",
    head: HEAD,
  });
  fetch.mockClear();
  expect(cachedPull(store.dataDir, "acme/app", "36")).toMatchObject({
    state: "open",
    head: HEAD,
    title: "Add trace",
  });
  expect(fetch).not.toHaveBeenCalled();
});
