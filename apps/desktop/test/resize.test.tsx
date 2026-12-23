import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PaneSplitter,
  type ResizeAxis,
  ResizeHandle,
  SideHandle,
} from "../src/renderer/src/components/ResizeHandle";
import {
  clampSize,
  fitSize,
  readSize,
  useStoredOpen,
  useStoredSize,
  writeSize,
} from "../src/renderer/src/components/sizes";
import { panelWidth, SHEET_MIN } from "../src/renderer/src/panel/ReadingPanel";
import { listLayout } from "../src/renderer/src/sheets/MemoryBrowser";
import { sessionLayout } from "../src/renderer/src/sheets/sessions/layout";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.resizing;
});

describe("stored sizes", () => {
  it("keeps a size per key, and null means the default", () => {
    expect(readSize("panel")).toBeNull();
    writeSize("panel", 512.4);
    expect(readSize("panel")).toBe(512);
    writeSize("panel", null);
    expect(readSize("panel")).toBeNull();
  });

  it("ignores what isn't a size", () => {
    localStorage.setItem("kepler.size.panel", "wide");
    expect(readSize("panel")).toBeNull();
  });

  it("clamps, and a max under the min gives the min", () => {
    expect(clampSize(100, 340, 900)).toBe(340);
    expect(clampSize(1000, 340, 900)).toBe(900);
    expect(clampSize(500, 340, 200)).toBe(340);
  });

  it("drops a stored size no surface could have (UI-9)", () => {
    localStorage.setItem("kepler.size.list.places", "99999");
    expect(readSize("list.places")).toBeNull();
  });

  it("fits a size where the room wins over the minimum (UI-3)", () => {
    expect(fitSize(1280, 340, 456)).toBe(456);
    expect(fitSize(640, 480, 456)).toBe(456);
    expect(fitSize(100, 340, 900)).toBe(340);
  });

  it("gives the stored size back fitted to its bounds, and fits it again when they change", () => {
    writeSize("panel", 1280);
    const { result, rerender } = renderHook(
      ({ max }) => useStoredSize("panel", { min: 340, max }),
      {
        initialProps: { max: 1500 },
      },
    );
    expect(result.current[0]).toBe(1280);
    rerender({ max: 456 });
    expect(result.current[0]).toBe(456);
    // What was stored is kept: on the big screen again, the wide panel comes back.
    expect(readSize("panel")).toBe(1280);
  });

  it("remembers a closed pane, and a pane never closed is open", () => {
    const first = renderHook(() => useStoredOpen("skills.preview"));
    expect(first.result.current[0]).toBe(true);
    act(() => first.result.current[1](false));
    expect(first.result.current[0]).toBe(false);
    first.unmount();
    const again = renderHook(() => useStoredOpen("skills.preview"));
    expect(again.result.current[0]).toBe(false);
    act(() => again.result.current[1](true));
    expect(localStorage.length).toBe(0);
  });

  it("a sessions list with its preview closed takes the whole width", () => {
    const open = sessionLayout(1200, null, null, false, true);
    expect(open).toMatchObject({ showReader: true, list: { width: 400, resizable: true } });
    const closed = sessionLayout(1200, null, null, false, false);
    expect(closed).toMatchObject({
      roomForReader: true,
      showReader: false,
      list: { width: 1180, resizable: false },
    });
    // The projects can still be dragged, and leave the list its smallest width.
    const rail = sessionLayout(1000, null, null, true, false).rail;
    expect(rail.resizable).toBe(true);
    expect(rail.max).toBe(340);
  });

  it("a right column grows as its edge moves left", () => {
    const onChange = vi.fn();
    const pane = { current: document.createElement("aside") };
    pane.current.getBoundingClientRect = () => ({ width: 300 }) as DOMRect;
    render(
      <SideHandle
        pane={pane}
        min={260}
        max={400}
        onChange={onChange}
        onReset={() => {}}
        label="Resize the choices"
      />,
    );
    const edge = screen.getByRole("separator", { name: "Resize the choices" });
    fireEvent.keyDown(edge, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(316);
    fireEvent.keyDown(edge, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(400);
  });

  it("the reading panel always leaves a whole sheet beside it (UI-1, UI-2, UI-3)", () => {
    for (const viewport of [820, 1024, 1180, 1440, 1920]) {
      for (const stored of [null, 300, 1280, 4000]) {
        for (const wide of [false, true]) {
          const width = panelWidth(stored, wide, viewport);
          // The sheet: the window less the 48px rail and the panel, all flush.
          expect(viewport - 48 - width).toBeGreaterThanOrEqual(SHEET_MIN);
          expect(width).toBeGreaterThan(0);
        }
      }
    }
    // At the smallest window History takes the reading column's room, not its own 640.
    expect(panelWidth(null, true, 820)).toBe(452);
    expect(panelWidth(null, false, 1440)).toBe(420);
    expect(panelWidth(null, true, 1440)).toBe(640);
  });

  it("the List folds by its own width and keeps the memories' column (UI-1, UI-10)", () => {
    // 820px window, panel open: about 356px of sheet. The places stack above the memories.
    expect(listLayout(356, null, null, true)).toEqual({ columns: "one" });
    // 820px window, no panel: no room for a reader beside 240 + 300.
    expect(listLayout(788, null, null, false)).toEqual({ columns: "two", nav: 240 });
    // 900px window: the memories give up width so the reader keeps its 300 (it had 248).
    expect(listLayout(868, null, null, false)).toEqual({ columns: "three", nav: 240, list: 328 });
    expect(listLayout(1150, null, null, false)).toEqual({ columns: "three", nav: 240, list: 380 });
    // A huge stored list width is fitted to what leaves the reader its 300px.
    expect(listLayout(1000, null, 900, false)).toEqual({ columns: "three", nav: 240, list: 460 });
    // Panel open with room: places and memories, the memories at least 300px.
    const two = listLayout(560, 360, null, true);
    expect(two).toEqual({ columns: "two", nav: 260 });
  });

  it("keeps a reader at side-panel widths unless the user chose a wider rail", () => {
    expect(listLayout(831, null, null, false)).toEqual({ columns: "three", nav: 231, list: 300 });
    expect(listLayout(831, null, 268, false)).toEqual({ columns: "three", nav: 231, list: 268 });
    expect(listLayout(831, 260, null, false)).toEqual({ columns: "two", nav: 260 });
  });

  it("fits the Sessions panes without losing the reader or exposing hidden resize targets", () => {
    for (const width of [640, 641, 820, 960, 961, 1200, 1900]) {
      for (const stored of [null, 1, 5000]) {
        const { rail, list } = sessionLayout(width, stored, stored);
        expect(rail.resizable).toBe(width > 960);
        expect(list.resizable).toBe(width > 640);
        if (width <= 960) expect(rail.width).toBe(60);
        if (width > 640) {
          expect(width - 20 - rail.width - list.width).toBeGreaterThanOrEqual(300);
          expect(list.width).toBeGreaterThanOrEqual(list.min);
          expect(list.width).toBeLessThanOrEqual(list.max);
        }
      }
    }
    expect(sessionLayout(1430, 265, 455)).toMatchObject({
      rail: { width: 265 },
      list: { width: 455 },
    });
  });

  it("switches to another key's size, and resets", () => {
    writeSize("sheet.wide.width", 900);
    const { result, rerender } = renderHook(({ k }) => useStoredSize(k), {
      initialProps: { k: "sheet.width" },
    });
    expect(result.current[0]).toBeNull();
    act(() => result.current[1](600));
    expect(result.current[0]).toBe(600);
    expect(readSize("sheet.width")).toBe(600);
    rerender({ k: "sheet.wide.width" });
    expect(result.current[0]).toBe(900);
    act(() => result.current[2]());
    expect(result.current[0]).toBeNull();
    expect(readSize("sheet.wide.width")).toBeNull();
  });
});

function Harness({ factor = 1, grow = -1 }: { factor?: 1 | 2; grow?: 1 | -1 }) {
  const ref = useRef(420);
  const [width, setWidth, reset] = useStoredSize("test");
  ref.current = width ?? 420;
  const x: ResizeAxis = {
    measure: () => ref.current,
    min: 300,
    max: () => 800,
    onChange: setWidth,
    grow,
    factor,
  };
  return (
    <>
      <output>{width ?? "default"}</output>
      <ResizeHandle edge="left" label="Resize the test" onReset={reset} x={x} />
    </>
  );
}

describe("ResizeHandle drag state (UI-11)", () => {
  const axis: ResizeAxis = {
    measure: () => 400,
    min: 300,
    max: () => 800,
    onChange: () => {},
    grow: -1,
  };
  const start = () => {
    const edge = screen.getByRole("separator");
    edge.setPointerCapture = () => {};
    edge.hasPointerCapture = () => false;
    edge.releasePointerCapture = () => {};
    fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientX: 10 });
    expect(document.documentElement.dataset.resizing).toBe("ew");
    expect(edge.hasAttribute("data-dragging")).toBe(true);
  };

  it("is cleared when the handle unmounts mid-drag", () => {
    const { unmount } = render(<ResizeHandle edge="left" x={axis} onReset={() => {}} label="e" />);
    start();
    unmount();
    expect(document.documentElement.dataset.resizing).toBeUndefined();
  });

  it("is cleared by Esc, by the window losing focus, and by a pointer cancel", () => {
    render(<ResizeHandle edge="left" x={axis} onReset={() => {}} label="e" />);
    start();
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false);
    expect(screen.getByRole("separator").hasAttribute("data-dragging")).toBe(false);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    start();
    fireEvent.blur(window);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    start();
    fireEvent.pointerCancel(screen.getByRole("separator"), { pointerId: 1 });
    expect(document.documentElement.dataset.resizing).toBeUndefined();
  });
});

const Splitter = ({ margin }: { margin: string }) => {
  const pane = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(256);
  return (
    <>
      <output>{width}</output>
      <PaneSplitter
        pane={pane}
        width={width}
        min={180}
        max={340}
        onChange={setWidth}
        onReset={() => setWidth(256)}
        label="Resize the pane"
      />
      <nav ref={pane} style={{ margin }} aria-label="pane" />
    </>
  );
};

describe("PaneSplitter measures the column a pane fills", () => {
  const rectOf = (px: number) =>
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: px,
    } as DOMRect);

  afterEach(() => vi.restoreAllMocks());

  it("adds the pane's horizontal margins to its box, so a one pixel drag moves one pixel", () => {
    rectOf(238); // a 256px column inset by 12px and 6px
    render(<Splitter margin="12px 6px 12px 12px" />);
    const edge = screen.getByRole("separator", { name: "Resize the pane" });
    edge.setPointerCapture = () => {};
    fireEvent.pointerDown(edge, { button: 0, clientX: 100, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 101, clientY: 0, pointerId: 1 });
    expect(screen.getByRole("status").textContent).toBe("257");
    // The DOM still measures 256 in this render. Announce the width being applied.
    expect(edge.getAttribute("aria-valuenow")).toBe("257");
  });

  it("adds nothing for a pane without margins", () => {
    rectOf(256);
    render(<Splitter margin="0" />);
    const edge = screen.getByRole("separator", { name: "Resize the pane" });
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    expect(screen.getByRole("status").textContent).toBe("272");
  });
});

describe("ResizeHandle", () => {
  it("drags the left edge: moving left widens, within the limits", () => {
    render(<Harness />);
    const edge = screen.getByRole("separator", { name: "Resize the test" });
    edge.setPointerCapture = () => {};
    edge.hasPointerCapture = () => true;
    edge.releasePointerCapture = () => {};
    fireEvent.pointerDown(edge, { button: 0, clientX: 500, clientY: 0, pointerId: 1 });
    expect(document.documentElement.dataset.resizing).toBe("ew");
    fireEvent.pointerMove(edge, { clientX: 400, clientY: 0, pointerId: 1 });
    expect(screen.getByRole("status").textContent).toBe("520");
    fireEvent.pointerMove(edge, { clientX: 0, clientY: 0, pointerId: 1 });
    expect(screen.getByRole("status").textContent).toBe("800");
    fireEvent.pointerUp(edge, { pointerId: 1 });
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    expect(readSize("test")).toBe(800);
  });

  it("moves both sides of a centred surface", () => {
    render(<Harness factor={2} grow={1} />);
    const edge = screen.getByRole("separator");
    edge.setPointerCapture = () => {};
    fireEvent.pointerDown(edge, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 50, clientY: 0, pointerId: 1 });
    expect(screen.getByRole("status").textContent).toBe("520");
  });

  it("resizes from the keyboard, and Enter or a double click resets", () => {
    render(<Harness />);
    const edge = screen.getByRole("separator");
    fireEvent.keyDown(edge, { key: "ArrowLeft" });
    expect(screen.getByRole("status").textContent).toBe("436");
    fireEvent.keyDown(edge, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByRole("status").textContent).toBe("372");
    fireEvent.keyDown(edge, { key: "End" });
    expect(screen.getByRole("status").textContent).toBe("800");
    fireEvent.keyDown(edge, { key: "Enter" });
    expect(screen.getByRole("status").textContent).toBe("default");
    fireEvent.keyDown(edge, { key: "Home" });
    expect(screen.getByRole("status").textContent).toBe("300");
    fireEvent.doubleClick(edge);
    expect(screen.getByRole("status").textContent).toBe("default");
  });
});
