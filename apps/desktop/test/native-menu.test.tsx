// Menus and questions on a Mac go to macOS; on Windows they stay in the page.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionMenu, type MenuEntry } from "../src/renderer/src/components/ActionMenu";
import { ConfirmDialog } from "../src/renderer/src/components/ConfirmDialog";
import { contextMenu, nativeAlertOpen } from "../src/renderer/src/components/native";

const popupMenu = vi.fn();
const showAlert = vi.fn();
function mac() {
  Object.assign(window, { kepler: { platform: "darwin", popupMenu, showAlert } });
}
afterEach(() => {
  cleanup();
  popupMenu.mockReset();
  showAlert.mockReset();
  Reflect.deleteProperty(window, "kepler");
});

const run = vi.fn();
const entries: MenuEntry[] = [
  { label: "Open", run },
  { label: "Gone", disabled: true, run },
  {
    label: "Sort",
    separator: true,
    choices: [
      { label: "Name", checked: true, radio: true, run },
      { label: "Date", checked: false, radio: true, run: () => run("date") },
    ],
  },
];

describe("ActionMenu", () => {
  it("opens the Mac menu under its button and runs the choice", async () => {
    mac();
    popupMenu.mockResolvedValue("2.1");
    render(<ActionMenu name="More" entries={entries} />);
    const button = screen.getByRole("button", { name: "More" });
    fireEvent.click(button);
    await waitFor(() => expect(run).toHaveBeenCalledWith("date"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(popupMenu.mock.calls[0]?.[0].items).toEqual([
      { id: "0", label: "Open", enabled: true },
      { id: "1", label: "Gone", enabled: false },
      { type: "separator" },
      {
        label: "Sort",
        submenu: [
          { id: "2.0", label: "Name", enabled: true, checked: true, radio: true },
          { id: "2.1", label: "Date", enabled: true, checked: false, radio: true },
        ],
      },
    ]);
    await waitFor(() => expect(button.getAttribute("aria-expanded")).toBe("false"));
  });

  it("keeps the page's menu for a list you can search, and on Windows", () => {
    mac();
    render(<ActionMenu name="Projects" search="Find" entries={entries} />);
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(screen.getByRole("menu", { name: "Projects" })).toBeTruthy();
    cleanup();
    Reflect.deleteProperty(window, "kepler");
    render(<ActionMenu name="More" entries={entries} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menu", { name: "More" })).toBeTruthy();
    expect(popupMenu).not.toHaveBeenCalled();
  });
});

describe("two-finger tap", () => {
  it("opens the Mac menu at the pointer", async () => {
    mac();
    popupMenu.mockResolvedValue(null);
    render(<div {...contextMenu(() => entries)}>Row</div>);
    expect(fireEvent.contextMenu(screen.getByText("Row"), { clientX: 30, clientY: 40 })).toBe(
      false,
    );
    await waitFor(() => expect(popupMenu.mock.calls[0]?.[0].at).toMatchObject({ x: 30, y: 40 }));
  });
  it("changes nothing on Windows", () => {
    expect(contextMenu(() => entries)).toEqual({});
  });
});

describe("ConfirmDialog", () => {
  const ask = (props: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => (
    <ConfirmDialog
      title="Delete it?"
      confirmLabel="Delete forever"
      destructive
      onConfirm={run}
      onCancel={() => run("cancelled")}
      {...props}
    >
      <p>
        It is removed from {"this Mac"}. <b>This can't be undone.</b>
      </p>
    </ConfirmDialog>
  );

  it("asks through one Mac alert, with the question's own words", async () => {
    mac();
    run.mockClear();
    let answer = (_: number) => {};
    showAlert.mockImplementation(() => new Promise((r) => (answer = r)));
    render(ask());
    await waitFor(() => expect(showAlert).toHaveBeenCalledTimes(1));
    expect(showAlert.mock.calls[0]?.[0]).toMatchObject({
      message: "Delete it?",
      detail: "It is removed from this Mac. This can't be undone.",
      buttons: ["Delete forever", "Cancel"],
      warning: true,
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(nativeAlertOpen()).toBe(true);
    await act(async () => answer(0));
    expect(run).toHaveBeenCalledWith();
    expect(nativeAlertOpen()).toBe(false);
  });

  it("takes the last button as Cancel", async () => {
    mac();
    run.mockClear();
    showAlert.mockResolvedValue(1);
    render(ask());
    await waitFor(() => expect(run).toHaveBeenCalledWith("cancelled"));
  });

  it("asks again with the reason when it failed, not while it is busy", async () => {
    mac();
    showAlert.mockResolvedValueOnce(0).mockResolvedValue(1);
    const { rerender } = render(ask());
    await waitFor(() => expect(showAlert).toHaveBeenCalledTimes(1));
    rerender(ask({ busy: true }));
    rerender(ask({ busy: false, error: "Couldn't delete it. The disk is full." }));
    await waitFor(() => expect(showAlert).toHaveBeenCalledTimes(2));
    expect(showAlert.mock.calls[1]?.[0].detail).toContain("The disk is full.");
  });

  it("offers each alternative as a button", async () => {
    mac();
    const keepB = vi.fn();
    showAlert.mockResolvedValue(1);
    render(
      ask({
        title: "Merge?",
        alternatives: [
          { label: "Keep “A”", run: vi.fn() },
          { label: "Keep “B”", run: keepB },
        ],
      }),
    );
    await waitFor(() => expect(keepB).toHaveBeenCalled());
    expect(showAlert.mock.calls[0]?.[0].buttons).toEqual(["Keep “A”", "Keep “B”", "Cancel"]);
  });

  it("stays the page's own dialog on Windows", () => {
    render(ask());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(showAlert).not.toHaveBeenCalled();
  });
});
