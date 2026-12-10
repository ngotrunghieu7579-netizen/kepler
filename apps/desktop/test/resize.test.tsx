import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ResizeAxis, ResizeHandle } from "../src/renderer/src/components/ResizeHandle";
import {
  clampSize,
  readSize,
  useStoredSize,
  writeSize,
} from "../src/renderer/src/components/sizes";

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
