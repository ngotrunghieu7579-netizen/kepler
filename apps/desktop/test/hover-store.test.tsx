import { describe, expect, it } from "vitest";
import {
  bodyHoverStore,
  clearsHoverOnLeave,
  HOVER_SOURCE,
  hoverStore,
} from "../src/renderer/src/space/hover-store";

describe("the hover stores", () => {
  it("tell listeners only of a change, and a body by what it is", () => {
    let told = 0;
    const stop = bodyHoverStore.subscribe(() => told++);
    bodyHoverStore.set({ kind: "planet", projectId: "p1" });
    bodyHoverStore.set({ kind: "planet", projectId: "p1" });
    expect(told).toBe(1);
    bodyHoverStore.set({ kind: "sun" });
    bodyHoverStore.set(null);
    expect(told).toBe(3);
    stop();
    hoverStore.set(null);
  });
});

describe("leaving the canvas", () => {
  it("clears the hover for the void, the dock or nothing", () => {
    const dock = document.createElement("button");
    document.body.append(dock);
    expect(clearsHoverOnLeave(dock)).toBe(true);
    expect(clearsHoverOnLeave(null)).toBe(true);
    dock.remove();
  });

  it("keeps it for a planet name or the list, which set their own (their enter came first)", () => {
    const labels = document.createElement("nav");
    labels.setAttribute(HOVER_SOURCE, "");
    const name = document.createElement("button");
    labels.append(name);
    document.body.append(labels);
    expect(clearsHoverOnLeave(name)).toBe(false);
    expect(clearsHoverOnLeave(labels)).toBe(false);
    labels.remove();
  });
});
