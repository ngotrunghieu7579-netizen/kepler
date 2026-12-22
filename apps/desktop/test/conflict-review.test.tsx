import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      return host.handlers[method]?.(params) ?? null;
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import { createQueryClient } from "../src/renderer/src/data/queries";
import { ConflictReview } from "../src/renderer/src/shell/ConflictReview";

const called = (method: string) => host.calls.filter((c) => c.method === method);

const memory = (id: string, title: string, createdAt = "2026-12-01T10:00:00.000Z") => ({
  project: "Kepler",
  memory: { id, title, body: title, source: "user", pinned: false, createdAt, projectId: "p1" },
});

const pair = (row: Record<string, unknown>, n = 1) => ({
  project: "Kepler",
  first: memory(`a${n}`, `Deploys go to Netlify ${n}`),
  second: memory(`b${n}`, `Deploys go to Vercel ${n}`, "2026-12-09T10:00:00.000Z"),
  row: {
    id: `r${n}`,
    a: `a${n}`,
    b: `b${n}`,
    state: "possible",
    model: "ai",
    score: 1,
    verdict: null,
    newer: null,
    point: null,
    ...row,
  },
});

/** A queue of reviews; a decision takes the first one away. */
function serve(...rows: Record<string, unknown>[]) {
  const queue = rows.map((row, i) => pair(row, i + 1));
  host.handlers = {
    reviewCounts: () => ({ total: queue.length, alerts: 0, enabled: true }),
    reviewPage: (p) => queue[p.offset as number] ?? null,
    reviewConflict: () => {
      queue.shift();
      return {};
    },
  };
}

const show = () =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ConflictReview close={() => {}} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  host.calls = [];
  // jsdom lacks CSS.escape, which user-event needs to move between radios.
  vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/[^\w-]/g, "\\$&") });
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
});
afterEach(cleanup);

const sent = () => called("reviewConflict")[0]?.params;
const button = (name: string) => screen.getByRole("button", { name });
const radios = () => screen.getAllByRole("radio") as HTMLInputElement[];
const off = (name: string) => button(name).getAttribute("aria-disabled") === "true";

describe("an AI suggestion", () => {
  it("replaced: older left, newer right and preselected; the button follows the selection", async () => {
    serve({ verdict: "replaced", newer: "a1", point: "The host moved." });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("Is one of these out of date?")).toBeTruthy();
    expect(screen.getByText("The host moved.")).toBeTruthy();
    expect(screen.getByText("Project: Kepler · Suggested by AI")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Which one should Memento keep?" })).toBeTruthy();
    // The AI's word decides which is newer, not the dates.
    const cards = screen.getAllByTestId("review-card");
    expect(cards[0]?.textContent).toMatch(/^Older.*Vercel/);
    expect(cards[1]?.textContent).toMatch(/^Newer.*Netlify/);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    expect(document.activeElement).toBe(radios()[1]);
    // Dates only where they differ.
    expect(cards[0]?.textContent).toMatch(/Saved by you, .*2026/);
    expect(screen.queryByRole("button", { name: "Previous review" })).toBeNull();
    expect(screen.getByText("The other one is marked as replaced, not deleted.")).toBeTruthy();

    await user.keyboard("{ArrowLeft}");
    expect(radios()[0]?.checked).toBe(true);
    expect(button("Keep older")).toBeTruthy();
    await user.keyboard("{ArrowRight}{Enter}");
    // Enter on a card only moves to the button.
    expect(document.activeElement).toBe(button("Keep newer"));
    expect(called("reviewConflict")).toHaveLength(0);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({ id: "r1", expected: "possible", action: "replace", keep: "a1" });
    expect(await screen.findByText("Nothing to review.")).toBeTruthy();
    expect(screen.getByText("Kept newer")).toBeTruthy();
    expect(document.activeElement).toBe(button("Close review"));
  });

  it("goes to the next review, focused on its title and not decidable by a double click", async () => {
    serve({ verdict: "replaced", newer: "b1" }, { verdict: "conflict" });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("1 of 2")).toBeTruthy();
    await user.dblClick(button("Keep newer"));
    expect(await screen.findByText("Do these disagree?")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Do these disagree?");
    await user.keyboard("{Enter}");
    expect(called("reviewConflict")).toHaveLength(1);
    expect(screen.getByText("Kept newer")).toBeTruthy();
    await waitFor(() => expect(off("Keep both")).toBe(false));
  });

  it("conflict: nothing is preselected, and the primary waits for a choice", async () => {
    serve({ verdict: "conflict", point: "They name different hosts." });
    const user = userEvent.setup();
    show();
    await screen.findByText("Do these disagree?");
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    expect(screen.queryByText("Older")).toBeNull();
    expect(off("Keep selected")).toBe(true);
    await user.click(button("Keep selected"));
    expect(called("reviewConflict")).toHaveLength(0);
    await user.click(screen.getByRole("radio", { name: /Netlify/ }));
    await user.click(button("Keep selected"));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({ id: "r1", expected: "possible", action: "replace", keep: "a1" });
  });

  it("same: Keep both dismisses, with the reason from More when typed", async () => {
    serve({ verdict: "same", point: "Both give the host." });
    const user = userEvent.setup();
    show();
    await screen.findByText("Are these the same?");
    expect(screen.queryByLabelText("Reason (optional)")).toBeNull();
    await user.click(button("More"));
    await user.type(screen.getByLabelText("Reason (optional)"), "Two sites");
    await user.click(button("Keep both"));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({
      id: "r1",
      expected: "possible",
      action: "dismiss",
      reason: "Two sites",
    });
  });

  it("More confirms a conflict, or merges into the selected memory with the user's text", async () => {
    serve({ verdict: "conflict" });
    const user = userEvent.setup();
    show();
    await screen.findByText("Do these disagree?");
    await user.click(button("More"));
    const more = screen.getByRole("region", { name: "More actions" });
    expect(within(more).getByRole("button", { name: "Confirm as a conflict" })).toBeTruthy();
    expect(within(more).getByRole("button", { name: "Different contexts" })).toBeTruthy();
    await user.click(within(more).getByRole("button", { name: "Merge" }));
    await user.type(screen.getByLabelText("Combined text"), "Deploys go to Vercel.");
    expect(off("Save merged text")).toBe(true);
    await user.click(screen.getByRole("radio", { name: /Vercel/ }));
    await user.click(button("Save merged text"));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({
      id: "r1",
      expected: "possible",
      action: "merge",
      keep: "b1",
      body: "Deploys go to Vercel.",
    });
  });

  it("an old confirmed review says nothing about the model that found it", async () => {
    serve({ state: "confirmed", model: "multi", score: 0.9 });
    show();
    expect(await screen.findByText("Read both memories before choosing.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/DeBERTa|score/);
  });

  it("once confirmed, still says what the AI found and asks for no reason", async () => {
    serve({ state: "confirmed", verdict: "conflict", point: "They name different hosts." });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("Confirmed conflict")).toBeTruthy();
    expect(screen.getByText("They name different hosts.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/mDeBERTa/);
    expect(screen.queryByLabelText("Reason")).toBeNull();
    await user.click(button("Keep both"));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({ id: "r1", expected: "confirmed", action: "dismiss" });
  });

  it("clamps long text behind Show more", async () => {
    serve({ verdict: "conflict" });
    const long = pair({ verdict: "conflict" });
    long.first.memory.body = "A long sentence about deploys. ".repeat(20);
    host.handlers.reviewPage = () => long;
    const user = userEvent.setup();
    show();
    await screen.findByText("Do these disagree?");
    await user.click(button("Show more"));
    expect(button("Show less").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("memories from two projects", () => {
  it("names each project on its card, in the radio's description and before replacing", async () => {
    const two = pair({ verdict: "replaced", newer: "b1" });
    two.second.project = "Hanoi trip";
    two.second.memory.projectId = "p2";
    serve({ verdict: "replaced", newer: "b1" });
    host.handlers.reviewPage = () => two;
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("From two projects · Suggested by AI")).toBeTruthy();
    const cards = screen.getAllByTestId("review-card");
    expect(cards[0]?.textContent).toContain("Project: Kepler");
    expect(cards[1]?.textContent).toContain("Project: Hanoi trip");
    const described = (radio: HTMLInputElement) =>
      (radio.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(described(radios()[0] as HTMLInputElement)).toContain("Project: Kepler");
    expect(described(radios()[1] as HTMLInputElement)).toContain("Project: Hanoi trip");
    expect(
      screen.getByText("The other one, in Kepler, is marked as replaced, not deleted."),
    ).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /Netlify/ }));
    expect(
      screen.getByText("The other one, in Hanoi trip, is marked as replaced, not deleted."),
    ).toBeTruthy();
  });

  it("says nothing extra when both are in one project", async () => {
    serve({ verdict: "conflict" });
    show();
    await screen.findByText("Do these disagree?");
    expect(screen.getByText("Project: Kepler · Suggested by AI")).toBeTruthy();
    expect(screen.getAllByTestId("review-card")[0]?.textContent).not.toContain("Project:");
  });
});

describe("a count that changes by more than one", () => {
  /** A list the decision can shrink or swap. */
  function list(length: number, after: (rows: ReturnType<typeof pair>[]) => void) {
    const rows = Array.from({ length }, (_, i) => pair({ verdict: "replaced" }, i + 1));
    host.handlers = {
      reviewCounts: () => ({ total: rows.length, alerts: 0, enabled: true }),
      reviewPage: (p) => rows[p.offset as number] ?? null,
      reviewConflict: () => {
        after(rows);
        return {};
      },
    };
  }

  it("from a later place, when several close at once", async () => {
    list(4, (rows) => rows.splice(1));
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("1 of 4")).toBeTruthy();
    await user.click(button("Next review"));
    await user.click(await screen.findByRole("button", { name: "Next review" }));
    expect(await screen.findByText("3 of 4")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Deploys go to Netlify 3")).toBeTruthy());
    await user.click(screen.getByRole("radio", { name: /Netlify/ }));
    await user.click(button("Keep selected"));
    expect(await screen.findByText("Deploys go to Netlify 1")).toBeTruthy();
    expect(screen.queryByText("Loading memories…")).toBeNull();
  });

  it("to none", async () => {
    list(3, (rows) => rows.splice(0));
    const user = userEvent.setup();
    show();
    await screen.findByText("1 of 3");
    await user.click(button("Keep both"));
    expect(await screen.findByText("Nothing to review.")).toBeTruthy();
  });

  it("not at all, when another replacement takes the place of the one answered", async () => {
    list(1, (rows) => rows.splice(0, 1, pair({ verdict: "replaced" }, 2)));
    const user = userEvent.setup();
    show();
    await screen.findByText("Deploys go to Netlify 1");
    await user.click(button("Keep both"));
    expect(await screen.findByText("Deploys go to Netlify 2")).toBeTruthy();
    expect(screen.getByText("Kept both")).toBeTruthy();
  });
});

describe("a review without a verdict", () => {
  it("uses the same layout, and still needs a reason", async () => {
    serve({ model: "checkout" });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("Do these disagree?")).toBeTruthy();
    expect(screen.getByText(/different working folders/)).toBeTruthy();
    expect(screen.getByText("Project: Kepler")).toBeTruthy();
    expect(off("Keep both")).toBe(true);
    await user.type(screen.getByLabelText("Reason"), "False alarm");
    await user.click(button("Keep both"));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({
      id: "r1",
      expected: "possible",
      action: "dismiss",
      reason: "False alarm",
    });
  });
});
