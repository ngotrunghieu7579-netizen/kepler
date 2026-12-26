import { type ComponentPropsWithRef, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { SearchEvent, SearchRequest } from "../../../shared/native";
import { currentPlatform } from "../data/platform";
import { panelOf } from "./native";
import { watchSize } from "./realm";
import "./search-input.css";

type Layout = "solo" | "group" | "inline";
type Props = Omit<ComponentPropsWithRef<"input">, "value" | "onChange"> & {
  layout: Layout;
  arrows?: boolean;
  value: string;
  onValue(value: string): void;
};

// Keep one controlled input in the layout. It owns the existing shortcuts and ref, and
// remains the editor on Windows, in previews and if AppKit cannot attach a control.
export function SearchInput({ layout, arrows = false, ref, onValue, ...props }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const change = useRef(onValue);
  const update = useRef<() => void>(undefined);
  useImperativeHandle(ref, () => input.current as HTMLInputElement, []);
  useLayoutEffect(() => {
    const node = input.current;
    if (
      currentPlatform() !== "darwin" ||
      !node ||
      !window.kepler?.setSearch ||
      !window.kepler.onSearch
    )
      return;
    const field = attach(
      node,
      layout,
      arrows,
      (value) => change.current(value),
      window.kepler.setSearch,
      window.kepler.onSearch,
    );
    update.current = field.schedule;
    return () => {
      update.current = undefined;
      field.dispose();
    };
  }, [layout, arrows]);
  useLayoutEffect(() => {
    change.current = onValue;
    update.current?.();
  });
  return <input {...props} ref={input} onChange={(e) => onValue(e.currentTarget.value)} />;
}

// Include the magnifier and border but leave room for match counts and step buttons.
// In Handoffs, filter buttons share this row. Only the icon and input belong to search.
function bounds(input: HTMLInputElement, layout: Layout) {
  const slot = layout === "group" ? (input.parentElement ?? input) : input;
  const rect = slot.getBoundingClientRect();
  const doc = slot.ownerDocument;
  let { x, y, width, height } = rect;
  if (layout === "inline") {
    const start = input.previousElementSibling?.getBoundingClientRect().left ?? x;
    width += x - start;
    x = start;
  } else if (layout === "group") {
    const count = slot.querySelector(":scope > [aria-live]");
    if (
      count &&
      (count.textContent || slot.querySelector(":scope > button:not([data-search-clear])"))
    )
      width = Math.min(width, count.getBoundingClientRect().left - x - 4);
    if (input.role === "combobox") {
      x += 12;
      width -= 24;
    }
  }
  if (height > 30) {
    y += (height - 30) / 2;
    height = 30;
  }
  if (width <= 0 || height <= 0 || input.closest("[inert], [hidden], [aria-hidden=true]")) return;
  // A native view sits above the whole web page. Never let it cover a dialog, popup
  // or scroll boundary. Leaving the DOM input in place also handles partial clipping.
  const owner = layout === "inline" ? input.parentElement : slot;
  for (const [left, top] of [
    [x + 4, y + height / 2],
    [x + width - 4, y + height / 2],
    [x + width / 2, y + 2],
    [x + width / 2, y + height - 2],
  ] as const) {
    if (!owner?.contains(doc.elementFromPoint(left, top))) return;
  }
  return { x, y, width, height };
}

// A synthetic key event invokes the page's shortcuts but has no browser Tab default.
function tab(input: HTMLInputElement, back: boolean) {
  const scope = input.closest("dialog[open], [aria-modal=true]") ?? input.ownerDocument;
  const items = [
    ...scope.querySelectorAll<HTMLElement>(
      "input,button,textarea,select,a[href],[tabindex],[contenteditable=true]",
    ),
  ].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      !el.closest("[inert]") &&
      el.checkVisibility({ visibilityProperty: true }),
  );
  const index = items.indexOf(input);
  if (index >= 0) items[(index + (back ? -1 : 1) + items.length) % items.length]?.focus();
}

function attach(
  input: HTMLInputElement,
  layout: Layout,
  arrows: boolean,
  change: (value: string) => void,
  send: (request: SearchRequest) => Promise<boolean>,
  listen: (listener: (event: SearchEvent) => void) => () => void,
) {
  const doc = input.ownerDocument;
  const view = doc.defaultView as Window & typeof globalThis;
  const panel = panelOf(input);
  const id = crypto.randomUUID();
  let attached = false;
  let stopped = false;
  let revision = 0;
  let last = "";
  let frame = 0;
  let focus: boolean | undefined;
  let select = false;
  let nativeFocus = false;

  function remove() {
    if (!attached) return;
    attached = false;
    nativeFocus = false;
    last = "";
    delete input.dataset.nativeSearch;
    void send({ id, panel, remove: true }).catch(() => {});
  }

  function measure() {
    frame = 0;
    if (stopped) return;
    const rect = bounds(input, layout);
    if (!rect) return remove();
    const active = input.getAttribute("aria-activedescendant");
    const request = {
      id,
      panel,
      ...rect,
      revision,
      value: input.value,
      placeholder: input.placeholder,
      label: input.getAttribute("aria-label") ?? input.placeholder,
      arrows,
      activeResult: active ? doc.getElementById(active)?.textContent?.trim() : undefined,
    };
    const next = JSON.stringify([
      request,
      view.devicePixelRatio,
      doc.documentElement.dataset.theme,
    ]);
    if (next === last && focus === undefined && !select) return;
    const takeFocus = focus ?? (!attached && doc.activeElement === input ? true : undefined);
    last = next;
    attached = true;
    void send({ ...request, focus: takeFocus, select })
      .then((ok) => {
        if (!attached || stopped || next !== last) return;
        if (ok) input.dataset.nativeSearch = layout;
        else dispose();
      })
      .catch(dispose);
    focus = undefined;
    select = false;
  }

  function schedule() {
    if (!frame && !stopped) frame = view.requestAnimationFrame(measure);
  }
  function focused() {
    if (nativeFocus) return;
    focus = true;
    schedule();
  }
  function blurred() {
    // When AppKit takes first responder Chromium loses window focus, while its
    // active element remains the proxy. This is not a request to dismiss AppKit.
    if (doc.activeElement === input) return;
    focus = false;
    schedule();
  }
  function selected() {
    if (input.value && input.selectionStart === 0 && input.selectionEnd === input.value.length) {
      select = true;
      schedule();
    }
  }

  const unsubscribe = listen((event) => {
    if (event.id !== id || !attached || event.revision < revision) return;
    revision = event.revision;
    if (event.type === "change") {
      change(event.value.slice(0, input.maxLength < 0 ? undefined : input.maxLength));
      schedule();
    } else if (event.type === "focus") {
      nativeFocus = true;
      input.focus({ preventScroll: true });
    } else if (event.type === "blur") {
      nativeFocus = false;
    } else if (event.type === "key" && event.key) {
      const handled = !input.dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key: event.key,
          bubbles: true,
          cancelable: true,
          shiftKey: event.shift,
          metaKey: event.meta,
          altKey: event.alt,
          ctrlKey: event.ctrl,
        }),
      );
      if (!handled && event.key === "Tab") tab(input, !!event.shift);
      if (!handled && event.key === "Enter") {
        // Match implicit form submission, including the disabled state of Save.
        input.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
      }
      if (!handled && event.key === "Escape") {
        const dialog = input.closest<HTMLDialogElement>("dialog[open]");
        if (dialog && input.value) change("");
        else dialog?.requestClose();
      }
      // While AppKit owns the keyboard Chromium may omit blur on the old element.
      if (doc.activeElement !== input) blurred();
    }
  });

  const resize = watchSize(input.parentElement ?? input, schedule);
  const mutations = new view.MutationObserver(schedule);
  mutations.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "open", "inert", "aria-hidden", "data-theme"],
  });
  view.addEventListener("resize", schedule);
  doc.addEventListener("scroll", schedule, true);
  doc.addEventListener("transitionend", schedule, true);
  doc.addEventListener("animationend", schedule, true);
  input.addEventListener("focus", focused);
  input.addEventListener("blur", blurred);
  input.addEventListener("select", selected);
  schedule();

  function dispose() {
    if (stopped) return;
    stopped = true;
    view.cancelAnimationFrame(frame);
    unsubscribe();
    resize();
    mutations.disconnect();
    view.removeEventListener("resize", schedule);
    doc.removeEventListener("scroll", schedule, true);
    doc.removeEventListener("transitionend", schedule, true);
    doc.removeEventListener("animationend", schedule, true);
    input.removeEventListener("focus", focused);
    input.removeEventListener("blur", blurred);
    input.removeEventListener("select", selected);
    remove();
  }
  return { schedule, dispose };
}
