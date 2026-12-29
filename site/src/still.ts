/** Whether the page's pictures stand still: the visitor's system asks for that, or they pressed Pause. */
class Still extends EventTarget {
  #asked = matchMedia("(prefers-reduced-motion: reduce)");
  #isPaused = false;
  constructor() {
    super();
    this.#asked.addEventListener("change", () => this.dispatchEvent(new Event("change")));
  }
  get matches() { return this.#asked.matches || this.#isPaused; }
  get isPaused() { return this.#isPaused; }
  set isPaused(is) {
    this.#isPaused = is;
    this.dispatchEvent(new Event("change"));
  }
}
export const still = new Still();
