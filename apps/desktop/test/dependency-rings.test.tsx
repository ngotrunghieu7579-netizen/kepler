import type { MemoryListRow, SceneMoon, SpaceScene } from "@kepler/backend/protocol";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { PerspectiveCamera, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) =>
      host.handlers[method]?.(params) ?? null,
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import { createQueryClient } from "../src/renderer/src/data/queries";
import {
  DependencyChanged,
  DependencyRings,
  dependencyChangedIds,
  placeRing,
} from "../src/renderer/src/space/DependencyRings";
import { galaxyMoons, galaxyPoint } from "../src/renderer/src/space/galaxy/dev-points";
import { advance, build, layout } from "../src/renderer/src/space/galaxy/dynamics";
import { MapPanel } from "../src/renderer/src/space/galaxy/MapPanel";
import { HoverTip } from "../src/renderer/src/space/galaxy/Tip";
import { groupRows, MemoryGroups } from "../src/renderer/src/space/PlanetList";

afterEach(cleanup);

const BASE = "base-memory";
const DEPENDENT = "dependent-memory";

const moon = (id: string, title: string, createdAt: string, changed?: true): SceneMoon => ({
  id,
  projectId: null,
  title,
  kind: "note",
  pinned: false,
  createdAt,
  ring: 0,
  ringKind: "note",
  slot: 0,
  slots: 1,
  x: 0,
  z: 0,
  ...(changed ? { dependencyChanged: changed } : {}),
});

/** About me with two loose memories (asteroids), the second one depending on a changed memory. */
function sample() {
  const data = {
    extent: 10,
    arcs: [],
    planets: [],
    sun: {
      radius: 1,
      band: { inner: 1, outer: 2 },
      memoryCount: 2,
      sessionCount: 0,
      lastActiveAt: null,
    },
    moons: [
      moon(BASE, "Auth uses sessions", "2026-12-16T10:00:00Z"),
      moon(DEPENDENT, "Logout clears the cookie", "2026-12-16T10:00:01Z", true),
    ],
  } as SpaceScene;
  const stars = build(data);
  const scene = layout(stars);
  advance(scene, 0);
  return { stars, scene };
}

describe("which memories wear the ring", () => {
  it("only the memories the scene flags", () => {
    const { stars } = sample();
    expect([...dependencyChangedIds(stars)]).toEqual([DEPENDENT]);
  });
});

describe("DependencyRings", () => {
  it("draws one hidden-from-readers ring per flagged memory in the scene and registers it", () => {
    const { scene } = sample();
    const rings = { current: new Map<string, HTMLSpanElement>() };
    // A flagged id the scene doesn't draw (archived since, say) gets no ring.
    const { container } = render(
      <DependencyRings scene={scene} changed={new Set([DEPENDENT, "gone"])} rings={rings} />,
    );
    const drawn = container.querySelectorAll("[data-dependency-ring]");
    expect(drawn).toHaveLength(1);
    const ring = drawn[0] as HTMLSpanElement;
    expect(ring.dataset.dependencyRing).toBe(DEPENDENT);
    expect(ring.getAttribute("aria-hidden")).toBe("true");
    expect(rings.current.get(DEPENDENT)).toBe(ring);
    cleanup();
    expect(rings.current.size).toBe(0);
  });

  it("draws nothing when no memory is flagged", () => {
    const { scene } = sample();
    const rings = { current: new Map<string, HTMLSpanElement>() };
    const { container } = render(
      <DependencyRings scene={scene} changed={new Set()} rings={rings} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("is centred on the moon, 6 px wider than its disc, and hides with its point", () => {
    const el = document.createElement("span");
    placeRing(el, false, 120.5, 80.25, 5);
    expect(el.hidden).toBe(false);
    expect(el.style.transform).toBe("translate3d(120.50px,80.25px,0) translate(-50%,-50%)");
    expect(parseFloat(el.style.width)).toBe(16);
    expect(parseFloat(el.style.height)).toBe(16);
    placeRing(el, true, 300, 300, 9);
    expect(el.hidden).toBe(true);
    // Hidden, it keeps its last place: nothing moves while it is not drawn.
    expect(parseFloat(el.style.width)).toBe(16);
    placeRing(el, false, 300, 300, 9);
    expect(el.hidden).toBe(false);
    expect(parseFloat(el.style.width)).toBe(24);
  });
});

describe("the dev hook", () => {
  it("moons() gives every memory body with its id and whether its dependency changed", () => {
    const { stars, scene } = sample();
    const moons = galaxyMoons(scene, dependencyChangedIds(stars));
    expect(moons.map((m) => [m.id, m.title, m.dependencyChanged])).toEqual([
      [BASE, "Auth uses sessions", false],
      [DEPENDENT, "Logout clears the cookie", true],
    ]);
    const body = scene.byId.get(DEPENDENT);
    expect(moons[1]).toMatchObject({ x: body?.x, z: body?.z });
  });

  it("point() projects a body's x and z at the body's own height, in window pixels", () => {
    const { scene } = sample();
    const body = scene.byId.get(DEPENDENT);
    if (!body) throw new Error("no body");
    // The belt is tilted: this body is off the plane, which is why point() looks its height up.
    expect(Math.abs(body.y)).toBeGreaterThan(0.1);
    const camera = new PerspectiveCamera(34, 1000 / 700, 0.07, 95000);
    camera.position.set(0, 120, 330);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const size = { width: 1000, height: 700, left: 64, top: 40 };
    const at = galaxyPoint(scene, camera, size, body.x, body.z);
    const v = new Vector3(body.x, body.y, body.z).project(camera);
    expect(at?.x).toBeCloseTo(64 + ((1 + v.x) * 1000) / 2, 6);
    expect(at?.y).toBeCloseTo(40 + ((1 - v.y) * 700) / 2, 6);
    // A point that is no body is on the plane.
    const plane = new Vector3(3, 0, 4).project(camera);
    expect(galaxyPoint(scene, camera, size, 3, 4)?.y).toBeCloseTo(
      40 + ((1 - plane.y) * 700) / 2,
      6,
    );
    // Behind the camera: null.
    camera.lookAt(0, 120, 1000);
    expect(galaxyPoint(scene, camera, size, 0, 0)).toBeNull();
  });
});

describe("the words", () => {
  it("the hover card of a flagged memory says so, others don't", () => {
    const { scene } = sample();
    const dependent = scene.byId.get(DEPENDENT);
    const base = scene.byId.get(BASE);
    if (!dependent || !base) throw new Error("no bodies");
    render(<HoverTip hover={dependent} links={0} changed tip={createRef()} />);
    const card = screen.getByRole("tooltip");
    expect(within(card).getByText("Dependency changed")).toBeTruthy();
    expect(card.textContent).toContain("Logout clears the cookie");
    cleanup();
    render(<HoverTip hover={base} links={0} changed={false} tip={createRef()} />);
    expect(screen.getByRole("tooltip").textContent).not.toContain("Dependency changed");
  });

  it("the card of a star or a topic never says it, whatever it is given", () => {
    const { scene } = sample();
    const star = scene.roots[0];
    if (!star) throw new Error("no star");
    render(<HoverTip hover={star} links={0} changed tip={createRef()} />);
    expect(screen.getByRole("tooltip").textContent).not.toContain("Dependency changed");
  });

  it("the words carry the hollow ring mark", () => {
    const { container } = render(<DependencyChanged />);
    expect(container.textContent).toBe("Dependency changed");
  });

  it("the All memories list says it on the flagged row, inside the row's button", () => {
    const row = (id: string, title: string): MemoryListRow => ({
      id,
      title,
      snippet: "",
      kind: "note",
      projectId: null,
      source: "user",
      sessionId: null,
      pinned: false,
      archived: false,
      createdAt: "2026-12-16T10:00:00Z",
      updatedAt: "2026-12-16T10:00:00Z",
    });
    const groups = groupRows([
      row(BASE, "Auth uses sessions"),
      row(DEPENDENT, "Logout clears the cookie"),
    ]);
    render(
      <MemoryGroups
        groups={groups}
        pending={false}
        projectId={null}
        onOpen={() => {}}
        changed={new Set([DEPENDENT])}
      />,
    );
    const flagged = screen.getByRole("button", { name: /Logout clears the cookie/ });
    expect(within(flagged).getByText("Dependency changed")).toBeTruthy();
    const plain = screen.getByRole("button", { name: /Auth uses sessions/ });
    expect(plain.textContent).not.toContain("Dependency changed");
  });

  it("the topics panel says it beside the flagged row, outside the row's button", () => {
    host.handlers = { listMemoryRows: () => [] };
    const { stars, scene } = sample();
    const star = stars[0];
    if (!star) throw new Error("no star");
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MapPanel
          size={{ width: 400, min: 260, max: 620, setWidth: () => {}, resetWidth: () => {} }}
          scene={scene}
          pair={null}
          compare={() => {}}
          star={star}
          selected={null}
          setTopic={() => {}}
          read={() => {}}
          leave={() => {}}
          allMemories={false}
          showMemories={() => {}}
          lit={null}
          highlight={() => {}}
          undo={[]}
          remember={() => {}}
        />
      </QueryClientProvider>,
    );
    // The row's button keeps the memory's title as its whole name.
    const open = screen.getByRole("button", { name: "Logout clears the cookie" });
    const entry = open.parentElement as HTMLElement;
    expect(within(entry).getByText("Dependency changed")).toBeTruthy();
    expect(open.textContent).toBe("Logout clears the cookie");
    // A screen reader on the button hears the words too.
    const words = within(entry).getByText("Dependency changed");
    expect(open.getAttribute("aria-describedby")).toBe(words.id);
    expect(words.id).not.toBe("");
    const other = screen.getByRole("button", { name: "Auth uses sessions" });
    expect((other.parentElement as HTMLElement).textContent).not.toContain("Dependency changed");
  });
});
