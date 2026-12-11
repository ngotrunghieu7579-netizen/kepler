import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ResizeAxis, ResizeHandle } from "../src/renderer/src/components/ResizeHandle";
import {
  clampSize,
  fitSize,
  readSize,
  useStoredSize,
  writeSize,
} from "../src/renderer/src/components/sizes";
import { panelWidth, SHEET_MIN } from "../src/renderer/src/panel/ReadingPanel";
import { listLayout } from "../src/renderer/src/sheets/MemoryBrowser";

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

  it("the reading panel always leaves a whole sheet beside it (UI-1, UI-2, UI-3)", () => {
    for (const viewport of [820, 1024, 1180, 1440, 1920]) {
      for (const stored of [null, 300, 1280, 4000]) {
        for (const wide of [false, true]) {
          const width = panelWidth(stored, wide, viewport);
          // The sheet: the window less its 16px margin, the panel and the panel's 28px.
          expect(viewport - 16 - (width + 28)).toBeGreaterThanOrEqual(SHEET_MIN);
          expect(width).toBeGreaterThan(0);
        }
      }
    }
    // At the smallest window History takes the reading column's room, not its own 640.
    expect(panelWidth(null, true, 820)).toBe(456);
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
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    start();
    fireEvent.blur(window);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    start();
    fireEvent.pointerCancel(screen.getByRole("separator"), { pointerId: 1 });
    expect(document.documentElement.dataset.resizing).toBeUndefined();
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
