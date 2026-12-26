import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchInput } from "../src/renderer/src/components/SearchInput";
import type { SearchEvent, SearchRequest } from "../src/shared/native";

function Field() {
  const [value, setValue] = useState("");
  return (
    <SearchInput
      layout="solo"
      type="search"
      aria-label="Search skills"
      placeholder="Search skills"
      value={value}
      onValue={setValue}
      onKeyDown={(e) => {
        if (e.key === "Escape") setValue("");
      }}
    />
  );
}

function setup(platform = "darwin", available = true) {
  const setSearch = vi.fn(async (_: SearchRequest) => available);
  const stop = vi.fn();
  let emit: (e: SearchEvent) => void = () => {};
  const onSearch = (listener: typeof emit) => {
    emit = listener;
    return stop;
  };
  Object.assign(window, { kepler: { setSearch, onSearch, platform } });
  const { unmount } = render(<Field />);
  const input = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search skills" });
  vi.spyOn(input, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 180, 28));
  const hit = vi.fn((): Element => input);
  Object.assign(document, { elementFromPoint: hit });
  return { setSearch, emit, input, stop, unmount, hit };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "kepler");
  Reflect.deleteProperty(document, "elementFromPoint");
});

describe("Mac search", () => {
  it("places the native control, mirrors edits and shortcuts, and removes it behind overlays", async () => {
    const { setSearch, emit, input, stop, unmount, hit } = setup();
    await waitFor(() => expect(input.dataset.nativeSearch).toBe("solo"));
    const request = setSearch.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      x: 10,
      y: 20,
      width: 180,
      height: 28,
      label: "Search skills",
      value: "",
    });
    const id = request?.id ?? "";
    act(() => emit({ type: "change", id, value: "lint", revision: 1 }));
    expect(input.value).toBe("lint");
    act(() => emit({ type: "change", id, value: "old", revision: 0 }));
    expect(input.value).toBe("lint");
    act(() => emit({ type: "key", id, value: "lint", revision: 1, key: "Escape" }));
    expect(input.value).toBe("");
    hit.mockReturnValue(document.body);
    fireEvent.scroll(document);
    await waitFor(() =>
      expect(setSearch).toHaveBeenLastCalledWith({ id, panel: undefined, remove: true }),
    );
    expect(input.dataset.nativeSearch).toBeUndefined();
    hit.mockReturnValue(input);
    fireEvent.scroll(document);
    await waitFor(() => expect(input.dataset.nativeSearch).toBe("solo"));
    unmount();
    expect(stop).toHaveBeenCalledOnce();
    expect(setSearch).toHaveBeenLastCalledWith({ id, panel: undefined, remove: true });
  });
  it("keeps the web input functional when AppKit is unavailable", async () => {
    const { input, stop } = setup("darwin", false);
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(input.dataset.nativeSearch).toBeUndefined();
    fireEvent.change(input, { target: { value: "still usable" } });
    expect(input.value).toBe("still usable");
  });
  it("never subscribes or sends native commands on Windows", () => {
    const { input, setSearch, stop, unmount } = setup("win32");
    fireEvent.change(input, { target: { value: "Windows" } });
    expect(input.value).toBe("Windows");
    unmount();
    expect(setSearch).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });
});
