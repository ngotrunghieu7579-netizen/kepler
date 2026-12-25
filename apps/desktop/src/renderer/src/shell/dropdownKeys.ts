/**
 * While a dropdown's list is open on Mac, its keys belong to it: Escape closes the list and not the
 * window behind it, and a typed letter finds an option and never runs a shortcut. The browser still
 * acts on the key, as that happens after the event. Install before anything else listens.
 */
export function keepDropdownKeys(target: Window = window) {
  target.addEventListener(
    "keydown",
    (event) => {
      if (target.document.querySelector("select:open")) event.stopImmediatePropagation();
    },
    true,
  );
}
