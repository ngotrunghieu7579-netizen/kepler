import {
  type ReactNode,
  type Ref,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { currentPlatform } from "../data/platform";
import { useMenuPresence } from "../shell/useMenuPresence";
import s from "./ActionMenu.module.css";
import { ChevronIcon, Icon, MoreIcon, SearchIcon } from "./icons";

export type MenuAction = {
  label: string;
  icon?: ReactNode;
  hint?: string;
  checked?: boolean;
  radio?: boolean;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  run: () => void;
};
export type MenuGroup = {
  label: string;
  icon?: ReactNode;
  hint?: string;
  separator?: boolean;
  choices: MenuAction[];
};
export type MenuEntry = MenuAction | MenuGroup;

type MenuProps = {
  name: string;
  entries: MenuEntry[];
  icon?: ReactNode;
  active?: boolean;
  search?: string;
  className?: string;
  align?: "start" | "end";
  triggerRef?: Ref<HTMLButtonElement>;
};
const focusable = (list: HTMLElement) =>
  Array.from(list.querySelectorAll<HTMLButtonElement>("button:enabled"));

/** One or two levels of actions. Keep both panels in the same focus and dismissal boundary. */
export function ActionMenu({
  name,
  icon,
  entries,
  active,
  search,
  className,
  align = "end",
  triggerRef,
}: MenuProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [branch, setBranch] = useState<string>();
  const shown = useMenuPresence(anchor);
  const shownBranch = useMenuPresence(branch ?? null);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const focusSub = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelHover = useCallback(() => clearTimeout(hoverTimer.current), []);
  const visible = entries.filter((entry) =>
    entry.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const current = visible.find(
    (item): item is MenuGroup => "choices" in item && item.label === shownBranch,
  );
  const close = useCallback(
    (restore: boolean) => {
      cancelHover();
      setAnchor(null);
      setBranch(undefined);
      // A Mac menu is still on screen while it closes: keep its list as it was.
      if (currentPlatform() !== "darwin") setQuery("");
      if (restore) anchor?.focus({ preventScroll: true });
    },
    [anchor, cancelHover],
  );
  const enter = (item: MenuGroup, button: HTMLButtonElement, keyboard: boolean) => {
    cancelHover();
    trigger.current = button;
    focusSub.current = keyboard;
    setBranch(item.label);
    if (keyboard && sub.current && branch === item.label) focusable(sub.current)[0]?.focus();
  };
  // At small widths the submenu opens towards the larger free edge.
  useLayoutEffect(() => {
    const menu = root.current;
    if (!anchor || !menu) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const w = menu.offsetWidth;
      const x = align === "start" ? r.left : r.right - w;
      const y =
        r.bottom + 5 + menu.offsetHeight > window.innerHeight - 8 && r.top > menu.offsetHeight + 12
          ? r.top - menu.offsetHeight - 5
          : r.bottom + 5;
      position(menu, x, y);
      menu.style.transformOrigin = `${Math.max(0, Math.min(w, r.left + r.width / 2 - menu.offsetLeft))}px ${y < r.top ? "bottom" : "top"}`;
      const flyout = sub.current;
      if (flyout && trigger.current) {
        // Layout coordinates keep a flyout anchored while its parent scales in.
        const edge = { left: menu.offsetLeft, right: menu.offsetLeft + w };
        const over = edge.right + flyout.offsetWidth + 8 > window.innerWidth;
        flyout.style.transformOrigin = over ? "right top" : "left top";
        position(
          flyout,
          over ? edge.left - flyout.offsetWidth + 2 : edge.right - 2,
          (currentPlatform() === "darwin"
            ? menu.offsetTop + trigger.current.offsetTop - menu.scrollTop
            : trigger.current.getBoundingClientRect().top) - 5,
        );
      }
    };
    place();
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    resize?.observe(menu);
    if (branch && sub.current) resize?.observe(sub.current);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [anchor, align, branch]);
  useLayoutEffect(() => {
    if (branch && sub.current && focusSub.current) {
      (
        sub.current.querySelector<HTMLButtonElement>('[aria-checked="true"]:enabled') ??
        focusable(sub.current)[0]
      )?.focus();
      focusSub.current = false;
    }
  }, [branch]);
  useLayoutEffect(() => {
    const menu = root.current;
    if (!anchor || !menu) return;
    (menu.querySelector("input") ?? focusable(menu)[0])?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !anchor.contains(target) &&
        !menu.contains(target) &&
        !sub.current?.contains(target)
      )
        close(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const child = sub.current?.inert ? null : sub.current;
      const fromChild = child?.contains(document.activeElement);
      const target = fromChild && child ? child : menu;
      const input = document.activeElement instanceof HTMLInputElement;
      const list = focusable(target);
      const at =
        document.activeElement instanceof HTMLButtonElement
          ? list.indexOf(document.activeElement)
          : -1;
      const key = event.key;
      if (key === "Escape" || (key === "ArrowLeft" && !input && fromChild)) {
        if (child) {
          cancelHover();
          setBranch(undefined);
          trigger.current?.focus();
        } else close(true);
      } else if (
        key === "ArrowRight" &&
        !input &&
        target === menu &&
        document.activeElement?.getAttribute("aria-haspopup") === "menu"
      ) {
        list[at]?.click();
      } else if (
        key === "ArrowUp" ||
        key === "ArrowDown" ||
        (!input && ["Home", "End"].includes(key))
      ) {
        cancelHover();
        if (!fromChild) setBranch(undefined);
        if (key === "ArrowUp" && at === 0 && target.querySelector("input"))
          target.querySelector("input")?.focus();
        else {
          const next =
            key === "End" || (key === "ArrowUp" && at === -1)
              ? list.length - 1
              : key === "Home"
                ? 0
                : (at + (key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
          list[next]?.focus();
        }
      } else if (key === "Enter" && input) {
        list[0]?.click();
      } else if (key === "Tab") {
        close(true);
        return;
      } else return;
      event.stopPropagation();
      event.preventDefault();
    };
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      cancelHover();
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, [anchor, cancelHover, close]);
  function row(item: MenuEntry, index: number, nested = false) {
    const group = "choices" in item;
    const selected = group && item.label === branch;
    const checked = group ? undefined : item.checked;
    return (
      <button
        key={item.label}
        type="button"
        aria-label={item.label}
        role={
          checked === undefined
            ? "menuitem"
            : nested || ("radio" in item && item.radio)
              ? "menuitemradio"
              : "menuitemcheckbox"
        }
        {...(checked === undefined ? {} : { "aria-checked": checked })}
        aria-haspopup={group ? "menu" : undefined}
        aria-expanded={group ? selected : undefined}
        aria-controls={selected ? `${id}-choices` : undefined}
        disabled={!group && item.disabled}
        data-danger={(!group && item.danger) || undefined}
        data-divider={(index > 0 && item.separator) || undefined}
        className={s.item}
        tabIndex={-1}
        onPointerEnter={(e) => {
          cancelHover();
          if (nested || e.pointerType === "touch") return;
          const el = e.currentTarget;
          hoverTimer.current = setTimeout(
            () => {
              if (!el.isConnected) return;
              if (group) enter(item, el, false);
              else setBranch(undefined);
            },
            branch ? 150 : 85,
          );
        }}
        onClick={(e) => {
          if (group) enter(item, e.currentTarget, true);
          else {
            close(true);
            item.run();
          }
        }}
      >
        {item.icon && <span className={s.symbol}>{item.icon}</span>}
        <span className={s.title}>{item.label}</span>
        {item.hint && <span className={s.hint}>{item.hint}</span>}
        {group ? (
          <ChevronIcon />
        ) : checked ? (
          <Icon size={14}>
            <path d="m5 12 4.5 4.5L19 7" />
          </Icon>
        ) : null}
      </button>
    );
  }
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={name}
        aria-label={name}
        className={className ?? s.trigger}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        aria-controls={anchor ? id : undefined}
        data-active={active || undefined}
        onClick={(e) => {
          if (anchor) return close(true);
          setQuery("");
          setAnchor(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !anchor) {
            e.preventDefault();
            setQuery("");
            setAnchor(e.currentTarget);
          }
        }}
      >
        {icon ?? <MoreIcon />}
      </button>
      {shown &&
        createPortal(
          <>
            <div
              className={s.menu}
              inert={!anchor || undefined}
              data-leaving={!anchor || undefined}
              ref={root}
              id={id}
              role="menu"
              aria-label={name}
            >
              {search && (
                <label className={s.find}>
                  <SearchIcon />
                  <input
                    aria-label={search}
                    placeholder={search}
                    value={query}
                    onChange={(e) => {
                      cancelHover();
                      setBranch(undefined);
                      setQuery(e.target.value);
                    }}
                  />
                </label>
              )}
              {visible.map((item, i) => row(item, i))}
              {!visible.length && <p className={s.none}>No matches</p>}
            </div>
            {current && (
              <div
                className={s.menu}
                ref={sub}
                inert={!branch || undefined}
                data-leaving={!branch || undefined}
                id={`${id}-choices`}
                role="menu"
                aria-label={current.label}
                onPointerEnter={cancelHover}
              >
                {current.choices.map((item, i) => row(item, i, true))}
              </div>
            )}
          </>,
          document.body,
        )}
    </>
  );
}

function position(menu: HTMLElement, x: number, y: number) {
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
}

type Option<T extends string> = { value: T; label: string; icon?: ReactNode; hint?: string };
export function choices<T extends string>(
  value: T,
  change: (next: T) => void,
  options: Option<T>[],
): MenuAction[] {
  return options.map((o) => ({
    label: o.label,
    icon: o.icon,
    hint: o.hint,
    checked: o.value === value,
    radio: true,
    run: () => change(o.value),
  }));
}
export function groupByChoice<T extends string>(
  label: string,
  icon: ReactNode,
  value: T,
  change: (next: T) => void,
  options: Option<T>[],
): MenuGroup {
  return {
    label,
    icon,
    hint: options.find((o) => o.value === value)?.label,
    choices: choices(value, change, options),
  };
}
