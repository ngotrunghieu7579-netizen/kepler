// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { keepDropdownKeys } from "../src/renderer/src/shell/dropdownKeys";

afterEach(() => vi.restoreAllMocks());

it("keeps keys from the window only while a dropdown is open", () => {
  // jsdom doesn't know :open, so say when there is an open list.
  let open: Element | null = null;
  vi.spyOn(document, "querySelector").mockImplementation((selector) =>
    selector === "select:open" ? open : null,
  );
  keepDropdownKeys();
  const shortcut = vi.fn();
  window.addEventListener("keydown", shortcut);
  const press = () => {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event;
  };

  open = document.createElement("select");
  // The browser still gets the key, which is how the list closes.
  expect(press().defaultPrevented).toBe(false);
  expect(shortcut).not.toHaveBeenCalled();

  open = null;
  press();
  expect(shortcut).toHaveBeenCalledTimes(1);
  window.removeEventListener("keydown", shortcut);
});
