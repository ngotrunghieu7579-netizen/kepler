// A Mac's panel windows (GlassPanel) have a document of their own, so an element in one is not an
// `instanceof` the main window's classes, and the main window's `document` doesn't hold it. Code
// that can run in a panel asks here instead.

export const isElement = (target: unknown): target is HTMLElement =>
  (target as Node | null)?.nodeType === 1;

export const isInput = (target: unknown): target is HTMLInputElement =>
  isElement(target) && target.localName === "input";

/** Watches an element's size with its own window's observer: another window's isn't told in time. */
export function watchSize(el: Element, changed: () => void): () => void {
  const view = el.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  const Observer = view?.ResizeObserver ?? globalThis.ResizeObserver;
  if (!Observer) return () => {};
  const observer = new Observer(changed);
  observer.observe(el);
  return () => observer.disconnect();
}

/** The document a node is in; the main window's when there is no node yet. */
export const documentOf = (node: Node | null | undefined): Document =>
  node?.ownerDocument ?? document;
