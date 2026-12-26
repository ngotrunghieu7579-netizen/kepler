// Native Mac menus and alerts: what the page may ask for, and what the main process makes of it.
import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const { alertOptions, parseAlert } = await import("../src/main/native-alert");
const { menuTemplate, parseMenu, popupMenu } = await import("../src/main/native-menu");
const { textMenuTemplate } = await import("../src/main/text-menu");
const { macMenuTemplate } = await import("../src/main/hardening");

describe("a menu asked for by the page", () => {
  const ask = (items: unknown, at: unknown = { x: 10, y: 20 }) => parseMenu({ items, at });

  it("keeps labels, checks, separators and one level of submenu", () => {
    const chosen: string[] = [];
    const { items } = ask([
      { id: "0", label: "Open" },
      { type: "separator" },
      { id: "1", label: "Pinned", checked: true, enabled: false },
      { label: "Sort", submenu: [{ id: "2.0", label: "Name", checked: true, radio: true }] },
    ]);
    const template = menuTemplate(items, (id) => chosen.push(id));
    expect(template.map((i) => [i.label, i.type, i.enabled, i.checked])).toEqual([
      ["Open", "normal", true, undefined],
      [undefined, "separator", undefined, undefined],
      ["Pinned", "checkbox", false, true],
      ["Sort", undefined, true, undefined],
    ]);
    const sub = template[3]?.submenu as MenuItemConstructorOptions[];
    expect(sub[0]).toMatchObject({ label: "Name", type: "radio", checked: true });
    (sub[0] as { click(): void }).click();
    expect(chosen).toEqual(["2.0"]);
  });

  it("shows an ampersand and shortens a very long title", () => {
    const { items } = ask([{ id: "0", label: `You & General ${"x".repeat(200)}` }]);
    const label = menuTemplate(items, () => {})[0]?.label ?? "";
    expect(label.startsWith("You && General")).toBe(true);
    expect(label.length).toBeLessThan(90);
    expect(label.endsWith("…")).toBe(true);
  });

  it("drops roles, accelerators and anything else the page adds", () => {
    const { items } = ask([{ id: "0", label: "Quit", role: "quit", accelerator: "Cmd+Q" }]);
    expect(Object.keys(menuTemplate(items, () => {})[0] ?? {}).sort()).toEqual([
      "click",
      "enabled",
      "label",
      "type",
    ]);
  });

  it.each([
    ["no items", []],
    ["not a list", "Open"],
    ["no id", [{ label: "Open" }]],
    ["no label", [{ id: "0" }]],
    [
      "a third level",
      [{ label: "a", submenu: [{ label: "b", submenu: [{ id: "0", label: "c" }] }] }],
    ],
    ["too many", Array.from({ length: 1001 }, (_, i) => ({ id: String(i), label: "x" }))],
  ])("refuses %s", (_why, items) => {
    expect(() => ask(items)).toThrow("Unknown menu");
  });

  it("refuses a position that isn't a number", () => {
    expect(() => ask([{ id: "0", label: "Open" }], { x: "1", y: Number.NaN })).toThrow(
      "Unknown menu",
    );
  });

  it("answers with the choice even when macOS closes the menu first, or null", async () => {
    let built: MenuItemConstructorOptions[] = [];
    const popup = vi.fn();
    const Menu = {
      buildFromTemplate: (t: MenuItemConstructorOptions[]) => {
        built = t;
        return { popup };
      },
    } as never;
    const request = ask([{ id: "0", label: "Open" }], { x: 10, y: 20 });
    const window = {} as never;
    const first = popupMenu(Menu, window, request, 1.5);
    expect(popup.mock.calls[0]?.[0]).toMatchObject({ window, x: 15, y: 30 });
    popup.mock.calls[0]?.[0].callback();
    (built[0] as { click(): void }).click();
    expect(await first).toBe("0");

    const second = popupMenu(Menu, window, request, 1);
    popup.mock.calls[1]?.[0].callback();
    expect(await second).toBeNull();
  });
});

describe("an alert asked for by the page", () => {
  it("defaults to the safe answer, which Escape gives too", () => {
    const options = alertOptions(
      parseAlert({
        message: "Delete it?",
        detail: "This can't be undone.",
        buttons: ["Delete forever", "Cancel"],
        warning: true,
      }),
    );
    expect(options).toMatchObject({
      type: "warning",
      message: "Delete it?",
      detail: "This can't be undone.",
      buttons: ["Delete forever", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
  });

  it.each([
    [null],
    [{ message: "", buttons: ["OK", "Cancel"] }],
    [{ message: "x", buttons: ["OK"] }],
    [{ message: "x", buttons: ["1", "2", "3", "4", "5"] }],
    [{ message: "x", buttons: ["OK", 2] }],
  ])("refuses %j", (value) => {
    expect(() => parseAlert(value)).toThrow("Unknown alert");
  });
});

describe("the text menu", () => {
  const params = {
    isEditable: false,
    selectionText: "",
    linkURL: "",
    misspelledWord: "",
    dictionarySuggestions: [] as string[],
    editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
  };
  const actions = { replace: vi.fn(), lookUp: vi.fn(), copy: vi.fn() };
  const names = (p: Partial<typeof params>) =>
    textMenuTemplate({ ...params, ...p }, actions).map((i) => i.role ?? i.label ?? "-");

  it("offers nothing on plain page background", () => {
    expect(names({})).toEqual([]);
  });
  it("offers Look Up and Copy on selected text", () => {
    expect(names({ selectionText: "planet" })).toEqual(["Look Up “planet”", "-", "copy"]);
  });
  it("offers editing and spelling in a field", () => {
    expect(
      names({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the", "ten"] }),
    ).toEqual(["the", "ten", "-", "cut", "copy", "paste", "selectAll"]);
  });
  it("copies a web link, and no other kind", () => {
    expect(names({ linkURL: "https://example.com/a" })).toEqual(["Copy Link"]);
    expect(names({ linkURL: "file:///etc/hosts" })).toEqual([]);
  });
});

describe("the Mac menu bar", () => {
  it("has Settings, New Memory and Search, each once, with its usual key", () => {
    const sent: string[] = [];
    const items = macMenuTemplate((c) => sent.push(c)).flatMap((m) =>
      Array.isArray(m.submenu) ? m.submenu : [],
    );
    const keys = items.flatMap((i) => (i.accelerator ? [[i.label, i.accelerator]] : []));
    expect(keys).toEqual([
      ["Settings…", "Cmd+,"],
      ["New Memory", "Cmd+N"],
      ["Undo", "Cmd+Z"],
      ["Search…", "Cmd+K"],
    ]);
    for (const i of items) if (i.accelerator) (i.click as () => void)();
    expect(sent).toEqual([",", "n", "z", "k"]);
    for (const role of ["quit", "cut", "copy", "paste", "selectAll", "close"])
      expect(
        items.some((i) => i.role === role),
        role,
      ).toBe(true);
  });
});
