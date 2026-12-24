// The picture: a counter leaves Stellar's surface, circles the session, and returns.
// Everything that moves stands for something: a tick is a block, a layer in the
// ground is a ledger, a dot is a hand-over or a commit read from Stellar.

import { blockNow } from "./pulse.ts";

const NS = "http://www.w3.org/2000/svg";
const TICKS = 100;
const LAYER = 24;
const TRAIL = 46;
const still = matchMedia("(prefers-reduced-motion: reduce)");

type Leg = "home" | "out" | "orbit" | "back" | "roll";
interface Point {
  x: number;
  y: number;
}

const at = <T extends SVGElement = SVGPathElement>(id: string) => document.getElementById(id) as unknown as T;
const ease = (t: number) => 1 - (1 - t) ** 4;

export class Chart {
  #hero = document.getElementById("flight")!;
  #sky = document.getElementById("sky")!;
  #surface = document.getElementById("surface")!;
  #leg: Leg = "home";
  /** How far along the leg, 0 to 1; on the orbit, turns from its left edge. */
  #along = 0;
  #leaving = false;
  #landing = false;
  #push = 0;
  #sending = false;
  #sent = 0;
  #trail: Point[] = [];
  #ticks: SVGLineElement[];
  #block = 0;
  #paused = false;
  #dots: { dot: SVGElement; path: "out" | "back"; along: number }[] = [];
  #ripple = 1;
  #rippleX = 0;
  #ledger = 0;
  #sink = 0;
  #marked = new Set<number>();
  #layers: SVGCircleElement[] = [];
  #last = performance.now();
  #size = { width: 0, height: 0, r: 0, sun: { x: 0, y: 0 }, curve: 1, top: 0, home: 0, land: 0 };

  constructor() {
    this.#ticks = Array.from({ length: TICKS }, () => document.createElementNS(NS, "line"));
    at("ticks").replaceChildren(...this.#ticks);
    new ResizeObserver(() => this.#measure()).observe(this.#hero);
    this.#measure();
    requestAnimationFrame(this.#draw);
  }

  get paused() {
    return this.#paused;
  }
  set paused(on: boolean) {
    this.#paused = on;
    // Standing still it never gets to the place where the way down starts.
    if (on && this.#leaving) this.#go("back");
  }
  get #still() {
    return still.matches || this.#paused;
  }

  leave() {
    this.#go("out");
  }
  arrive() {
    this.#go("orbit");
  }
  /** Flies back almost to the ground, and waits there for `land`. */
  comeBack() {
    this.#landing = false;
    if (this.#still || this.#leg !== "orbit") this.#go("back");
    else this.#leaving = true;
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
  /** The count went up. */
  beat() {
    this.#push = 1;
  }
  /** Someone's record went up, or a commit came down. */
  passBy(path: "out" | "back") {
    if (this.#still || document.hidden || this.#dots.length > 12) return;
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("r", "5");
    at("traffic").append(dot);
    this.#dots.push({ dot, path, along: 0 });
  }
  /** Stellar closed a ledger: the ground gains a layer. */
  close(ledger: number) {
    if (this.#ledger && !this.#still) this.#sink = Math.min(4, ledger - this.#ledger);
    this.#ledger = ledger;
    this.#paint();
  }
  /** This session wrote something in that ledger. */
  mark(ledger: number) {
    this.#marked.add(ledger);
    this.#paint();
  }

  #go(leg: Leg) {
    this.#leg = leg;
    this.#along = 0;
    this.#leaving = false;
    if (leg !== "orbit") this.#trail = [];
  }

  #measure() {
    const hero = this.#hero.getBoundingClientRect();
    const sky = this.#sky.getBoundingClientRect();
    const [width, height] = [hero.width, hero.height];
    const top = this.#surface.getBoundingClientRect().top - hero.top;
    const drop = Math.min(110, width * 0.075);
    const curve = ((width / 2) ** 2 + drop ** 2) / (2 * drop);
    const r = Math.min(sky.width * 0.2, sky.height * 0.27, 138);
    const orbit = r * 1.5;
    const sun = { x: sky.left - hero.left + sky.width * 0.56, y: sky.top - hero.top + sky.height * 0.45 };
    this.#size = {
      width,
      height,
      r,
      sun,
      curve,
      top,
      home: Math.max(34, sun.x - orbit - Math.min(260, width * 0.16)),
      land: Math.min(width - 34, sun.x + orbit * 1.12),
    };
    const inSky = { sx: sun.x - sky.left + hero.left, sy: sun.y - sky.top + hero.top };
    for (const [name, value] of Object.entries({ ...inSky, r, drop })) {
      this.#hero.style.setProperty(`--${name}`, `${value}px`);
    }

    const { home, land } = this.#size;
    const [hy, ly] = [this.#ground(home), this.#ground(land)];
    at("chart").setAttribute("viewBox", `0 0 ${width} ${height}`);
    at("ground").setAttribute("d", `M0 ${top + drop}A${curve} ${curve} 0 0 1 ${width} ${top + drop}V${height}H0Z`);
    at("out").setAttribute(
      "d",
      `M${home} ${hy}C${home} ${hy - (hy - sun.y) * 0.75} ${sun.x - orbit} ${sun.y + (hy - sun.y) * 0.75} ${sun.x - orbit} ${sun.y}`,
    );
    at("back").setAttribute(
      "d",
      `M${sun.x + orbit} ${sun.y}C${sun.x + orbit} ${sun.y + (ly - sun.y) * 0.6} ${land} ${ly - (ly - sun.y) * 0.5} ${land} ${ly}`,
    );
    for (const [id, radius] of [["orbit", orbit], ["session", r]] as const) {
      const circle = at(id);
      for (const [name, value] of Object.entries({ cx: sun.x, cy: sun.y, r: radius })) {
        circle.setAttribute(name, String(value));
      }
    }
    this.#ticks.forEach((tick, i) => {
      const look = { x1: sun.x, x2: sun.x, y1: sun.y - r - 9, y2: sun.y - r - 9 - r * 0.13 };
      for (const [name, value] of Object.entries(look)) tick.setAttribute(name, String(value));
      tick.setAttribute("transform", `rotate(${(i * 360) / TICKS} ${sun.x} ${sun.y})`);
    });
    this.#layers = Array.from({ length: Math.ceil((height - top) / LAYER) + 1 }, () =>
      document.createElementNS(NS, "circle"),
    );
    for (const layer of this.#layers) {
      layer.setAttribute("cx", String(width / 2));
      layer.setAttribute("cy", String(top + curve));
    }
    at("layers").replaceChildren(...this.#layers);
    this.#trail = [];
    this.#paint();
  }

  /** The height of the ground at `x`. */
  #ground(x: number) {
    const { curve, top, width } = this.#size;
    return top + curve - Math.sqrt(curve ** 2 - (x - width / 2) ** 2);
  }

  #paint() {
    this.#layers.forEach((layer, i) => {
      layer.classList.toggle("ours", this.#marked.has(this.#ledger - i));
      layer.setAttribute("r", String(Math.max(0, this.#size.curve - Math.max(0, i + 1 - this.#sink) * LAYER)));
    });
  }

  #draw = (now: number) => {
    requestAnimationFrame(this.#draw);
    const seconds = Math.min(0.1, (now - this.#last) / 1000);
    this.#last = now;
    this.#push *= Math.exp(-seconds * 4);
    this.#fly(seconds);
    if (scrollY > this.#size.height) return;

    const craft = this.#where();
    place(at("craft"), craft);
    this.#trail.push(craft);
    if (this.#trail.length > TRAIL) this.#trail.shift();
    at("trail").setAttribute("d", this.#still ? "" : `M${this.#trail.map((p) => `${p.x} ${p.y}`).join("L")}`);
    at("session").setAttribute("r", String(this.#size.r * (1 + this.#push * 0.045)));

    if (this.#sink > 0) {
      this.#sink = this.#sink < 0.01 ? 0 : this.#sink * Math.exp(-seconds * 3.2);
      this.#paint();
    }
    if (!this.#still) this.#sweep(now);

    at("pulse").classList.toggle("on", this.#sending);
    if (this.#sending) {
      this.#sent += seconds * 0.7;
      if (this.#sent >= 1) {
        this.#sent = 0;
        this.#splash();
      }
      place(at("pulse"), point("back", this.#still ? 0.5 : this.#sent ** 1.4));
    }
    this.#dots = this.#dots.filter((d) => {
      d.along += seconds / 2.2;
      if (d.along >= 1) {
        d.dot.remove();
        if (d.path === "back") this.#splash();
        return false;
      }
      place(d.dot, point(d.path, d.along));
      return true;
    });
    if (this.#ripple < 1) {
      this.#ripple = Math.min(1, this.#ripple + seconds / 1.1);
      const ring = at("ripple");
      const wide = ease(this.#ripple) * 120;
      const [from, to] = [this.#rippleX - wide, this.#rippleX + wide];
      const { curve } = this.#size;
      ring.setAttribute("d", `M${from} ${this.#ground(from)}A${curve} ${curve} 0 0 1 ${to} ${this.#ground(to)}`);
      ring.style.opacity = String(1 - this.#ripple);
    }
  };

  #fly(seconds: number) {
    const near = this.#still ? 1 : 1 - Math.exp(-seconds * (this.#landing ? 5 : 0.5));
    if (this.#leg === "out") this.#along += (0.97 - this.#along) * near;
    if (this.#leg === "orbit" && !this.#still) {
      const before = this.#along % 1;
      this.#along += seconds * (0.1 + this.#push * 0.35 + (this.#leaving ? 0.5 : 0));
      // The way down starts on the right, half a turn from where it came in.
      if (this.#leaving && before < 0.5 && this.#along % 1 >= 0.5) this.#go("back");
    }
    if (this.#leg === "back") {
      this.#along += ((this.#landing ? 1.02 : 0.86) - this.#along) * near;
      if (this.#along >= 1) {
        this.#landing = false;
        this.#splash();
        this.#go(this.#still ? "home" : "roll");
      }
    }
    if (this.#leg === "roll") {
      this.#along += seconds / 2.4;
      if (this.#along >= 1) this.#go("home");
    }
  }

  /** One tick a block, at the pace measured from the session. */
  #sweep(now: number) {
    const block = Math.floor(blockNow(now) ?? 0);
    if (block <= this.#block) return;
    const from = Math.max(this.#block + 1, block - TICKS + 1);
    this.#block = block;
    for (const tick of this.#ticks) tick.classList.remove("now");
    for (let i = from; i <= block; i++) this.#ticks[i % TICKS]!.classList.add("now");
  }

  #splash() {
    this.#ripple = this.#still ? 1 : 0;
    this.#rippleX = this.#size.land;
  }

  #where(): Point {
    const { sun, home, land } = this.#size;
    if (this.#leg === "home") return { x: home, y: this.#ground(home) - 12 };
    if (this.#leg === "roll") {
      const x = land + (home - land) * (1 - (1 - this.#along) ** 3);
      return { x, y: this.#ground(x) - 12 };
    }
    if (this.#leg !== "orbit") return point(this.#leg, this.#along);
    const turn = this.#along * 2 * Math.PI;
    const orbit = this.#size.r * 1.5;
    return { x: sun.x - orbit * Math.cos(turn), y: sun.y - orbit * Math.sin(turn) };
  }
}

function point(path: "out" | "back", along: number): Point {
  const line = at(path);
  return line.getPointAtLength(line.getTotalLength() * Math.min(1, along));
}

function place(shape: SVGElement, { x, y }: Point) {
  shape.setAttribute("transform", `translate(${x} ${y})`);
}
