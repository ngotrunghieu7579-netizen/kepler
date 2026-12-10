import type { SpaceScene } from "@kepler/backend/protocol";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HoverCard } from "../src/renderer/src/space/HoverCard";
import { bodyHoverStore, hoverStore } from "../src/renderer/src/space/hover-store";
import { moonLabelId, planetLabelId, sunLabelId } from "../src/renderer/src/space/label-layout";
import { createLabelRegistry } from "../src/renderer/src/space/label-registry";

const scene = {
  extent: 10,
  sun: {
    radius: 1,
    band: { inner: 1, outer: 2 },
    memoryCount: 4,
    sessionCount: 0,
    lastActiveAt: null,
  },
  planets: [
    {
      projectId: "p1",
      name: "Garden",
      description: "Vegetables on the balcony.",
      memoryCount: 1,
      sessionCount: 12,
      lastActiveAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    },
  ],
  moons: [
    {
      id: "m1",
      projectId: "p1",
      title: "Tomatoes need staking",
      kind: "decision",
      pinned: true,
      createdAt: "2026-11-20T09:00:00.000Z",
    },
  ],
  arcs: [],
} as unknown as SpaceScene;

afterEach(() => {
  act(() => {
    hoverStore.set(null);
    bodyHoverStore.set(null);
  });
  cleanup();
});

function show(hidden = false) {
  const registry = createLabelRegistry();
  render(<HoverCard scene={scene} registry={registry} hidden={hidden} />);
  return registry;
}

describe("the hover card", () => {
  it("shows nothing when nothing is hovered", () => {
    const registry = show();
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(registry.card.anchor).toBeNull();
  });

  it("a moon: its title, kind, date and pin, anchored to that moon", () => {
    const registry = show();
    act(() => hoverStore.set("m1"));
    const card = screen.getByRole("tooltip");
    expect(card.textContent).toContain("Tomatoes need staking");
    expect(card.textContent).toContain("Decision");
    expect(card.textContent).toContain("Nov 20");
    expect(screen.getByRole("img", { name: "Pinned" })).toBeTruthy();
    expect(registry.card.anchor).toBe(moonLabelId("m1"));
    expect(registry.card.node).toBe(card);
  });

  it("a planet: name, description, counts in the singular and plural, and last active", () => {
    const registry = show();
    act(() => bodyHoverStore.set({ kind: "planet", projectId: "p1" }));
    const card = screen.getByRole("tooltip");
    expect(card.textContent).toContain("Garden");
    expect(card.textContent).toContain("Vegetables on the balcony.");
    expect(card.textContent).toMatch(/Memory\s*1/);
    expect(card.textContent).toMatch(/Sessions\s*12/);
    expect(card.textContent).toContain("Last active");
    expect(registry.card.anchor).toBe(planetLabelId("p1"));
  });

  it("the sun is About me, with no Last active before anything happened", () => {
    const registry = show();
    act(() => bodyHoverStore.set({ kind: "sun" }));
    const card = screen.getByRole("tooltip");
    expect(card.textContent).toContain("About me");
    expect(card.textContent).toMatch(/Memories\s*4/);
    expect(card.textContent).not.toContain("Last active");
    expect(registry.card.anchor).toBe(sunLabelId);
  });

  it("a moon wins over the planet behind it", () => {
    show();
    act(() => {
      bodyHoverStore.set({ kind: "planet", projectId: "p1" });
      hoverStore.set("m1");
    });
    expect(screen.getByRole("tooltip").textContent).toContain("Tomatoes need staking");
    expect(screen.getByRole("tooltip").textContent).not.toContain("Garden");
  });

  it("shows nothing while a sheet is over the space", () => {
    const registry = show(true);
    act(() => hoverStore.set("m1"));
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(registry.card.anchor).toBeNull();
  });
});
