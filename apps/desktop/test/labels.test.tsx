import type { SpaceScene } from "@kepler/backend/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyHoverStore } from "../src/renderer/src/space/hover-store";
import { Labels } from "../src/renderer/src/space/Labels";
import { createLabelRegistry } from "../src/renderer/src/space/label-registry";

afterEach(cleanup);

const scene = {
  sun: { radius: 1, band: { inner: 0, outer: 3 } },
  planets: [
    {
      projectId: "p1",
      name: "Garden",
      ramp: "sage",
      surface: null,
      x: 10,
      z: 0,
      radius: 1,
      band: { inner: 1, outer: 3 },
      memoryCount: 2,
      description: "",
      orbit: 0,
      orbitRadius: 5,
      angle: 0,
      tier: 0,
      sessionCount: 0,
      lastActiveAt: "2026-12-01T00:00:00.000Z",
    },
    {
      projectId: "p2",
      name: "Hanoi trip",
      ramp: "iris",
      surface: null,
      x: -9,
      z: 4,
      radius: 1,
      band: { inner: 1, outer: 3 },
      memoryCount: 1,
      description: "",
      orbit: 0,
      orbitRadius: 5,
      angle: 0,
      tier: 0,
      sessionCount: 0,
      lastActiveAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  moons: [
    {
      id: "m1",
      projectId: "p1",
      title: "Tomatoes need staking",
      kind: "note",
      pinned: false,
      x: 11,
      z: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      ring: 0,
      ringKind: "note",
      slot: 0,
      slots: 1,
    },
    {
      id: "m2",
      projectId: "p1",
      title: "Raised beds",
      kind: "fact",
      pinned: true,
      x: 9,
      z: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      ring: 0,
      ringKind: "note",
      slot: 0,
      slots: 1,
    },
  ],
  arcs: [],
  extent: 13,
} as unknown as SpaceScene;

const view = (over: Partial<Parameters<typeof Labels>[0]> = {}) => {
  const onFocusProject = vi.fn();
  const onFocusSun = vi.fn();
  const utils = render(
    <Labels
      scene={scene}
      visible={new Set(["sun", "planet:p1", "planet:p2"])}
      registry={createLabelRegistry()}
      inert={false}
      onFocusProject={onFocusProject}
      onFocusSun={onFocusSun}
      {...over}
    />,
  );
  return { ...utils, onFocusProject, onFocusSun };
};

describe("<Labels>", () => {
  it("is a navigation named Space with a button for the sun and each planet", () => {
    view();
    const nav = screen.getByRole("navigation", { name: "Space" });
    expect(nav).toBeTruthy();
    for (const name of ["About me", "Garden", "Hanoi trip"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("a planet button focuses its project", async () => {
    const { onFocusProject } = view();
    await userEvent.click(screen.getByRole("button", { name: "Garden" }));
    expect(onFocusProject).toHaveBeenCalledWith("p1");
    // The planet view it opens replaces the card, which would otherwise hang over it.
    expect(bodyHoverStore.get()).toBeNull();
  });

  it("the sun's button focuses the sun, not a project", async () => {
    const { onFocusProject, onFocusSun } = view();
    await userEvent.click(screen.getByRole("button", { name: "About me" }));
    expect(onFocusSun).toHaveBeenCalledOnce();
    expect(onFocusProject).not.toHaveBeenCalled();
  });

  it("never shows a memory title: those are only in the hover card", () => {
    view({ visible: new Set(["sun", "planet:p1", "moon:m1"]) });
    expect(screen.queryByText("Tomatoes need staking")).toBeNull();
  });

  it("marks a label placed or not", () => {
    view({ visible: new Set(["sun", "planet:p1"]) });
    expect(screen.getByRole("button", { name: "Hanoi trip" }).getAttribute("data-hidden")).toBe("");
    expect(screen.getByRole("button", { name: "Garden" }).getAttribute("data-hidden")).toBeNull();
  });

  it("pointing at a name, or tabbing to it, shows that body's card", async () => {
    view();
    const garden = screen.getByRole("button", { name: "Garden" });
    await userEvent.hover(garden);
    expect(bodyHoverStore.get()).toEqual({ kind: "planet", projectId: "p1" });
    await userEvent.unhover(garden);
    expect(bodyHoverStore.get()).toBeNull();
    screen.getByRole("button", { name: "About me" }).focus();
    expect(bodyHoverStore.get()).toEqual({ kind: "sun" });
    screen.getByRole("button", { name: "About me" }).blur();
    expect(bodyHoverStore.get()).toBeNull();
  });

  it("registers each label's node for the projector, and lets go of it", () => {
    const registry = createLabelRegistry();
    const { unmount } = view({ registry });
    expect(registry.nodes.has("planet:p1")).toBe(true);
    expect(registry.nodes.has("sun")).toBe(true);
    unmount();
    expect(registry.nodes.size).toBe(0);
  });

  it("is inert under a sheet", () => {
    view({ inert: true });
    expect(
      screen.getByRole("navigation", { hidden: true, name: "Space" }).hasAttribute("inert"),
    ).toBe(true);
  });
});
