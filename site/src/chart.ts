// The picture: a counter leaves Stellar, circles the session, and returns.

const TICKS = 60;
const at = (id: string) => document.getElementById(id) as unknown as SVGGeometryElement;
const still = matchMedia("(prefers-reduced-motion: reduce)");

type Leg = "home" | "out" | "orbit" | "back";

export class Chart {
  #leg: Leg = "home";
  /** How far along the leg, 0 to 1; on the orbit, turns from the top. */
  #along = 0;
  #landing = false;
  #push = 0;
  #sending = false;
  #sent = 0;
  #ticks: SVGLineElement[];
  #last = performance.now();

  constructor() {
    this.#ticks = Array.from({ length: TICKS }, (_, i) => {
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      const look = { x1: 770, x2: 770, y1: 96, y2: 80, transform: `rotate(${i * 6} 770 220)` };
      for (const [name, value] of Object.entries(look)) line.setAttribute(name, String(value));
      return line;
    });
    document.getElementById("ticks")!.replaceChildren(...this.#ticks);
    requestAnimationFrame(this.#draw);
  }

  leave() {
    this.#go("out");
  }
  arrive() {
    this.#go("orbit");
  }
  /** Flies back as far as Stellar's edge, and waits there for `land`. */
  comeBack() {
    this.#landing = false;
    this.#go("back");
  }
  land() {
    this.#landing = true;
  }
  /** Back to where it was when a step failed. */
  stay(leg: "home" | "orbit") {
    this.#go(leg);
  }
  sending(on: boolean) {
    this.#sending = on;
    this.#sent = 0;
  }
  count(value: number) {
    this.#push = 1;
    // A full ring stays full until the next one starts.
    const lit = value === 0 ? 0 : ((value - 1) % TICKS) + 1;
    this.#ticks.forEach((tick, i) => tick.classList.toggle("on", i < lit));
  }

  #go(leg: Leg) {
    this.#leg = leg;
    this.#along = 0;
  }

  #draw = (now: number) => {
    const seconds = Math.min(0.1, (now - this.#last) / 1000);
    this.#last = now;
    this.#push *= 0.94;
    const near = still.matches ? 1 : 1 - Math.exp(-seconds * (this.#landing ? 6 : 0.45));
    if (this.#leg === "out") this.#along += (0.96 - this.#along) * near;
    if (this.#leg === "orbit" && !still.matches) this.#along += seconds * (0.12 + this.#push * 0.5);
    if (this.#leg === "back") {
      this.#along += ((this.#landing ? 1.02 : 0.9) - this.#along) * near;
      if (this.#along >= 1) {
        this.#landing = false;
        this.#go("home");
      }
    }
    place(at("craft"), this.#where());
    this.#sent = (this.#sent + seconds * 0.6) % 1;
    at("pulse").classList.toggle("on", this.#sending);
    if (this.#sending) place(at("pulse"), point("back", still.matches ? 0.5 : this.#sent));
    requestAnimationFrame(this.#draw);
  };

  #where() {
    if (this.#leg === "home") return point("out", 0);
    if (this.#leg !== "orbit") return point(this.#leg, this.#along);
    const turn = this.#along * 2 * Math.PI;
    return { x: 770 + 158 * Math.sin(turn), y: 220 - 158 * Math.cos(turn) };
  }
}

function point(path: "out" | "back", along: number) {
  const line = at(path);
  return line.getPointAtLength(line.getTotalLength() * Math.min(1, along));
}

function place(shape: SVGElement, { x, y }: { x: number; y: number }) {
  shape.setAttribute("transform", `translate(${x} ${y})`);
}
