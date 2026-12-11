// @vitest-environment jsdom
// The wheel over the space zooms it, over the names and the legend too, unless the legend has
// more rows to scroll (SP-23).
import { afterEach, describe, expect, it } from "vitest";
import { wheelScrollsList } from "../src/renderer/src/space/wheel";

const sized = (el: HTMLElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
  return el;
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("wheelScrollsList", () => {
  it("leaves the wheel to a list that has more to show", () => {
    document.body.innerHTML = `<div data-space><ul data-scrolls><li><button>Garden</button></li></ul></div>`;
    sized(document.querySelector("ul") as HTMLElement, 900, 300);
    expect(wheelScrollsList(document.querySelector("button"))).toBe(true);
  });

  it("zooms over a list that shows all its rows, over a name, and over the canvas", () => {
    document.body.innerHTML = `<div data-space><ul data-scrolls><li><button id="row">Garden</button></li></ul><nav><button id="name">Garden</button></nav><canvas></canvas></div>`;
    sized(document.querySelector("ul") as HTMLElement, 300, 300);
    expect(wheelScrollsList(document.getElementById("row"))).toBe(false);
    expect(wheelScrollsList(document.getElementById("name"))).toBe(false);
    expect(wheelScrollsList(document.querySelector("canvas"))).toBe(false);
    expect(wheelScrollsList(null)).toBe(false);
  });
});
