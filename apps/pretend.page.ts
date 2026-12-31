// A page for tests, with as much of a browser as the sign-in uses, and what somebody does in its dialog.

import { Store } from "./pretend.ts";

/** As much of a page's elements as the sign-in uses. */
export class Element extends EventTarget {
  [key: string]: unknown;
  children: Element[] = [];
  parent?: Element;
  dataset: Record<string, string> = {};
  style = {};
  textContent = "";
  tag = "";
  append(...inside: (Element | string)[]) {
    for (const one of inside) {
      if (typeof one === "string") this.textContent += one;
      else {
        one.remove();
        this.children.push(Object.assign(one, { parent: this }));
      }
    }
  }
  replaceChildren(...inside: Element[]) {
    this.children = [];
    this.textContent = "";
    this.append(...inside);
  }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  setAttribute() {}
  getBoundingClientRect() { return { bottom: 0, right: 0 }; }
  get lastElementChild() { return this.children.at(-1); }
  get all(): Element[] { return this.children.flatMap((one) => [one, ...one.all]); }
  querySelectorAll(tag: string) { return this.all.filter((one) => one.tag === tag); }
  querySelector(tag: string) { return this.querySelectorAll(tag)[0]; }
  focus() {}
  click() {}
  showModal() { this.open = true; }
  hidePopover() {}
  showPopover() { for (const on of ["onbeforetoggle", "ontoggle"]) (this[on] as (e: object) => void)({ newState: "open" }); }
  close() {
    if (!this.open) return;
    this.open = false;
    (this.onclose as (() => void) | undefined)?.();
  }
  press() { (this.onclick as () => void)(); }
}
export const body = new Element();
/** What the page listens to, apart from its elements. */
let events = new EventTarget();
export const tell = (event: string) => events.dispatchEvent(new Event(event));
/** The page is gone, and with it what it heard and showed. */
export function leave() {
  events = new EventTarget();
  body.replaceChildren();
  document.hidden = false;
}
const addEventListener = (...given: Parameters<EventTarget["addEventListener"]>) => events.addEventListener(...given);
export const page = { reloads: 0 };
export const document = ({
  body, documentElement: { clientWidth: 0 }, activeElement: null, hidden: false, createElement: (tag: string) => Object.assign(new Element(), { tag }), addEventListener,
});
Object.assign(globalThis, {
  innerWidth: 0,
  document,
  sessionStorage: new Store(),
  window: { PublicKeyCredential: {}, setTimeout: setTimeout.bind(globalThis) },
  HTMLElement: Element,
  location: { hostname: "localhost", reload: () => void page.reloads++ },
  addEventListener,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
});

Object.defineProperty(navigator, "onLine", { value: true, writable: true, configurable: true });

/** So that whatever waits for an answer has it. */
export const turns = async () => { for (let i = 0; i < 150; i++) await null; };
export const dialog = () => body.children.find(({ tag }) => tag === "dialog");
/** The button with this text or name. */
export const buttonOf = (label: string) => dialog()!.all.find((one) =>
  one.tag === "button" && [one, ...one.all].some(({ textContent, ariaLabel }) => textContent === label || ariaLabel === label))!;
export const press = async (label: string) => {
  buttonOf(label).press();
  await turns();
};
export const says = (what: RegExp) => dialog()!.all.some(({ textContent }) => what.test(textContent));
