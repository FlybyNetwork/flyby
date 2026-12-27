// The two layers in fine lines: Stellar's ledgers below, the session's blocks running above, and a record
// that rises from one to the other and settles back. Everything follows from the moment it is given,
// so the same moment always looks the same, on the page and in a film.

import { BEND, cut, type Flight, glide, mix, type Place, rise } from "./flight.ts";

export interface Moment {
  /** The session's height, with a fraction. */
  block: number;
  /** Blocks a second. */
  pace: number;
  /** The last ledger that closed, and the seconds since. */
  ledger: number;
  since: number;
  /** Seconds between ledgers. */
  every: number;
  /** Why there is no news of either. */
  silent: { session: string; stellar: string };
  records: Flight[];
  /** Blocks with a change of the record. */
  changed(block: number): boolean;
}

const ROWS = 7;
const PITCH = 24;
const CELL = 18;
const WIDE = ROWS * PITCH;
const SLAB = 148;
const [YAW, TILT] = [(-20 * Math.PI) / 180, (33 * Math.PI) / 180];
const [HIGH, LOW] = [112, -112];
/** Where a record's middle is, on Stellar and on the session. */
const HEIGHTS = [LOW + 18, HIGH + 34] as const;
const CUBE = 34;
const INK = "247 248 248";
const HOT = "253 218 36";
/** Seconds it takes the row of ledgers to move up by one. */
const SLIDE = 0.8;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const settle = (k: number) => 1 - (1 - clamp(k)) ** 4;

type Spot = readonly [x: number, y: number];

/** A record in the picture: over which ledgers it rose and comes down, all places it has been to, the last of which it is at, and those ahead. */
interface Way {
  record: Flight;
  start: number;
  end: number;
  been: Place[];
  ahead: Place[];
  past: { places: Place[]; from: number; light: number }[];
}

export class Strips {
  readonly #c: CanvasRenderingContext2D;
  readonly #w: number;
  readonly #h: number;
  readonly #size: number;
  /** How far back a strip is seen. */
  readonly #far: number;
  readonly #middle: Spot;

  /** `edge` is where text begins, from the left. */
  constructor(c: CanvasRenderingContext2D, w: number, h: number, readonly edge = 0.04 * w) {
    [this.#c, this.#w, this.#h] = [c, w, h];
    this.#size = Math.max(0.5, Math.min(1.35, w / 1440, h / 560));
    this.#far = w / this.#size / Math.cos(YAW);
    // The newest blocks stand at the right, with room for those to come.
    this.#middle = [w * (w < 700 ? 0.86 : 0.8), h * (w < 700 ? 0.4 : 0.42)];
  }

  /** From along a strip, up, and across it, to a spot in the picture: seen from the side and above, without perspective. */
  at(x: number, y: number, z: number): Spot {
    const [right, near] = [x * Math.cos(YAW) - z * Math.sin(YAW), x * Math.sin(YAW) + z * Math.cos(YAW)];
    return [this.#middle[0] + right * this.#size, this.#middle[1] + (near * Math.sin(TILT) - y * Math.cos(TILT)) * this.#size];
  }

  #line(spots: Spot[], close = false) {
    const c = this.#c;
    spots.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    if (close) c.closePath();
  }

  #square(x: number, y: number, z: number, side: number) {
    this.#line([this.at(x, y, z), this.at(x + side, y, z), this.at(x + side, y, z + side), this.at(x, y, z + side)], true);
  }

  #stroke(colour: string, alpha: number, width = 1) {
    this.#c.lineWidth = width;
    this.#c.strokeStyle = `rgb(${colour} / ${alpha})`;
    this.#c.stroke();
  }

  #fill(colour: string, alpha: number) {
    this.#c.fillStyle = `rgb(${colour} / ${alpha})`;
    this.#c.fill();
  }

  draw(m: Moment) {
    const c = this.#c;
    c.clearRect(0, 0, this.#w, this.#h);
    c.lineJoin = "round";
    this.#ledgers(m);
    const ways = m.records.filter((r) => r.seen).map((record) => this.#way(m, record));
    const isLow = ({ been }: Way) => been.at(-1)![1] < HIGH;
    for (const over of [false, true]) {
      if (over) this.#blocks(m);
      for (const way of ways) {
        this.#path(way, over);
        if (isLow(way) !== over) this.#cube(way);
      }
    }
    // Both ends run out into the dark.
    const fade = c.createLinearGradient(0, 0, this.#w, 0);
    for (const [at, dark] of [[0, 1], [0.07, 0.86], [0.18, 0.45], [0.34, 0], [0.9, 0], [1, 1]] as const) fade.addColorStop(at, `rgb(0 0 0 / ${dark})`);
    c.globalCompositeOperation = "destination-out";
    c.fillStyle = fade;
    c.fillRect(0, 0, this.#w, this.#h);
    c.globalCompositeOperation = "source-over";
    this.#name(HIGH, "Flyby session", m.silent.session || (m.pace > 3 ? `a block every ${(1000 / m.pace).toFixed(0)} ms` : m.pace ? "at rest" : ""));
    this.#name(LOW, "Stellar", m.silent.stellar || (m.ledger ? `a ledger every ${m.every.toFixed(m.every < 9.95 ? 1 : 0)} s` : ""));
  }

  /** The two edges a strip runs between, on past the newest block. */
  #rails(y: number, alpha: number) {
    const far = this.#far * 1.2;
    this.#c.beginPath();
    for (const z of [-WIDE / 2 - 9, WIDE / 2 + 9]) this.#line([this.at(-far, y, z), this.at(far, y, z)]);
    this.#stroke(INK, alpha);
  }

  #blocks({ block, pace, changed }: Moment) {
    const c = this.#c;
    this.#rails(HIGH, 0.1);
    if (!block) return;
    const now = Math.floor(block);
    // Whole columns move on as the newest one fills.
    const run = (block / ROWS) * PITCH;
    const kept = Math.min(1400, Math.ceil(this.#far / PITCH) * ROWS);
    const place = (n: number) => ({ x: Math.floor(n / ROWS) * PITCH - run, z: (n % ROWS) * PITCH - WIDE / 2 + (PITCH - CELL) / 2 });
    const old: number[] = [];
    c.beginPath();
    for (let n = Math.max(0, now - kept); n < now - 150; n++) {
      if (changed(n)) old.push(n);
      const { x, z } = place(n);
      this.#square(x, HIGH, z, CELL);
    }
    this.#stroke(INK, 0.15);
    for (const n of old) {
      const { x, z } = place(n);
      c.beginPath();
      this.#square(x, HIGH, z, CELL);
      this.#fill(HOT, 0.14);
      this.#stroke(HOT, 0.65);
    }
    for (let n = Math.max(0, now - 150); n <= now; n++) {
      const age = block - n;
      const seconds = age / Math.max(1, pace);
      const { x, z } = place(n);
      const lands = settle(seconds / 0.4);
      const ours = changed(n);
      const colour = ours ? HOT : INK;
      const fresh = Math.exp(-age / 34);
      const y = HIGH + (1 - lands) * 46;
      if (lands < 0.97) {
        // The line it came down.
        c.beginPath();
        this.#line([this.at(x + CELL / 2, y + 60 * (1 - lands), z + CELL / 2), this.at(x + CELL / 2, y, z + CELL / 2)]);
        this.#stroke(colour, 0.35 * (1 - lands));
      }
      c.beginPath();
      this.#square(x, y, z, CELL);
      this.#fill(colour, (ours ? 0.14 : 0) + 0.3 * Math.exp(-age / 9) * lands);
      this.#stroke(colour, ours ? 0.65 + 0.35 * fresh : 0.15 + 0.8 * fresh * lands);
    }
  }

  #ledgers({ ledger, since, every }: Moment) {
    const c = this.#c;
    this.#rails(LOW, 0.1);
    if (!ledger) return;
    const slid = this.#slid(since);
    const inset = (WIDE - SLAB) / 2;
    const thick = 13;
    const many = Math.ceil(this.#far / WIDE) + 1;
    for (let k = many; k >= 0; k--) {
      const x = -(k + 1) * WIDE + inset + slid;
      const z = -SLAB / 2;
      const [a, b, d, e] = [this.at(x, LOW, z), this.at(x + SLAB, LOW, z), this.at(x + SLAB, LOW, z + SLAB), this.at(x, LOW, z + SLAB)];
      if (k === 0) {
        // The open one, as far as its ledger has come.
        c.beginPath();
        this.#line([a, b, d, e], true);
        this.#stroke(INK, 0.12);
        const corners = [e, d, b, a, e];
        let left = clamp((since - SLIDE * 0.6) / Math.max(0.2, every - SLIDE * 0.6)) * 4;
        c.beginPath();
        c.moveTo(...e);
        let pen: Spot = e;
        for (let i = 0; i < 4 && left > 0; i++, left--) {
          const [from, to] = [corners[i]!, corners[i + 1]!];
          const part = Math.min(1, left);
          pen = [mix(from[0], to[0], part), mix(from[1], to[1], part)];
          c.lineTo(...pen);
        }
        this.#stroke(INK, 0.9, 1.25);
        c.beginPath();
        c.arc(pen[0], pen[1], 2.2, 0, 2 * Math.PI);
        this.#fill(INK, since > SLIDE * 0.6 ? 1 : 0);
        continue;
      }
      const fresh = k === 1 ? Math.exp(-since * 1.4) : 0;
      c.beginPath();
      this.#line([a, b, d, e], true);
      this.#fill(INK, 0.018 + 0.2 * fresh);
      this.#stroke(INK, 0.3 + 0.6 * fresh);
      c.beginPath();
      const [corner, under, side] = [this.at(x, LOW - thick, z), this.at(x, LOW - thick, z + SLAB), this.at(x + SLAB, LOW - thick, z + SLAB)];
      this.#line([a, corner, under, side, d]);
      this.#line([e, under]);
      this.#stroke(INK, 0.16 + 0.3 * fresh);
      this.#text((ledger - k + 1).toLocaleString("en"), x + 12, LOW, z + SLAB - 14, `rgb(${INK} / ${0.42 + 0.5 * fresh})`, '500 15px "Geist Mono Variable", monospace');
    }
  }

  /** How far the row of ledgers still has to move up after the last one closed. */
  #slid(since: number) {
    return (1 - glide(since, 0, SLIDE)) * WIDE;
  }

  /** Text that lies in a strip. */
  #text(text: string, x: number, y: number, z: number, colour: string, font: string) {
    const c = this.#c;
    const [from, along, across] = [this.at(x, y, z), this.at(x + 10, y, z), this.at(x, y, z + 10)];
    c.save();
    c.transform((along[0] - from[0]) / 10, (along[1] - from[1]) / 10, (across[0] - from[0]) / 10, (across[1] - from[1]) / 10, from[0], from[1]);
    c.font = font;
    c.fillStyle = colour;
    c.fillText(text, 0, 0);
    const { width } = c.measureText(text);
    c.restore();
    return width;
  }

  /** What a strip is, along its far edge. Both begin at the same distance from the left. */
  #name(y: number, name: string, pace: string) {
    const tall = Math.max(21, 14 / this.#size);
    const font = (weight: number) => `${weight} ${tall}px "Geist Variable", system-ui, sans-serif`;
    const z = -WIDE / 2 - 24;
    const x = (this.edge - this.at(0, y, z)[0]) / (Math.cos(YAW) * this.#size);
    const wide = this.#text(name, x, y, z, `rgb(${INK})`, font(500));
    this.#text(pace, x + wide + tall * 0.6, y, z, `rgb(${INK} / 0.6)`, font(400));
  }

  /** Where a record is in the picture. */
  spot(m: Pick<Moment, "ledger" | "since">, record: Flight) {
    return this.at(...this.#way(m, record).been.at(-1)!, 0);
  }

  #way({ ledger, since }: Pick<Moment, "ledger" | "since">, record: Flight): Way {
    const slid = this.#slid(since);
    // Where a ledger lies: the open one at the right, those that closed to its left.
    const lies = (n: number) => Math.max(-this.#far * 1.1, (n - ledger - 1.5) * WIDE + slid);
    const open = -WIDE / 2;
    const { left, home, up, down, set } = record;
    const start = left === undefined ? open : mix(open, lies(left), home === undefined ? set : 1);
    const end = home === undefined ? open : mix(open, lies(home), set);
    // On the session it keeps up with the newest blocks, a little before the place where it will come down.
    const before = (end: number, start: number) => Math.max(start, end - BEND * 1.3);
    const top = before(end, start);
    const past = record.past.map(({ from, to, light }) => {
      const [a, b] = [lies(from), lies(to)];
      return { places: [...rise(a, before(b, a), HEIGHTS), ...rise(b, before(b, a), HEIGHTS).reverse()], from: a, light };
    });
    if (!down) {
      const [been, ahead] = cut(rise(start, top, HEIGHTS), up);
      return { record, start, end, been, ahead, past };
    }
    const [back, ahead] = cut(rise(end, top, HEIGHTS).reverse(), down);
    return { record, start, end, been: [...rise(start, top, HEIGHTS), ...back], ahead, past };
  }

  /** The way it went, from the ledger it left, along the session, and down to the one it joins: the part over the session's blocks, or under. */
  #path({ record: { seen, left, home, down }, start, end, been, ahead, past }: Way, over: boolean) {
    const c = this.#c;
    if (!over) {
      for (const { from, light } of past) this.#mark(from, "", seen * light * 0.6);
      this.#mark(start, left === undefined ? "Locking" : "Locked here", seen);
      if (down) this.#mark(end, home === undefined ? "Releasing" : "Released here", seen * glide(down, 0, 0.3));
    }
    const line = (places: Place[]) => {
      c.beginPath();
      for (let i = 1; i < places.length; i++) {
        const [[ax, ay], [bx, by]] = [places[i - 1]!, places[i]!];
        // A part that goes through the blocks is cut where it does.
        const k = ay === by ? 0 : clamp((HIGH - ay) / (by - ay));
        const through = mix(ax, bx, k);
        const under = Math.min(ay, by) < HIGH;
        const above = Math.max(ay, by) > HIGH;
        if (over ? !above : !under) continue;
        const [from, to]: [Place, Place] = under && above
          ? (ay < by) === over ? [[through, HIGH], [bx, by]] : [[ax, ay], [through, HIGH]]
          : [[ax, ay], [bx, by]];
        this.#line([this.at(from[0], from[1], 0), this.at(to[0], to[1], 0)]);
      }
    };
    for (const { places, light } of past) {
      line(places);
      this.#stroke(HOT, 0.7 * light * seen, 1.25);
    }
    line(been);
    this.#stroke(HOT, 0.7 * seen, 1.25);
    if (!down || down === 1) return;
    line(ahead);
    c.setLineDash([2, 5]);
    this.#stroke(HOT, 0.6 * seen);
    c.setLineDash([]);
  }

  /** The ledger it left or joins, with the place it stood in. */
  #mark(x: number, text: string, seen: number) {
    const c = this.#c;
    c.beginPath();
    this.#square(x - SLAB / 2, LOW, -SLAB / 2, SLAB);
    this.#fill(HOT, 0.05 * seen);
    this.#stroke(HOT, 0.8 * seen, 1.25);
    c.beginPath();
    this.#square(x - CUBE / 2, LOW, -CUBE / 2, CUBE);
    this.#stroke(HOT, 0.45 * seen);
    this.#text(text, x - SLAB / 2 + 12, LOW, SLAB / 2 - 33, `rgb(${HOT} / ${seen})`, '500 16px "Geist Variable", system-ui, sans-serif');
  }

  #cube({ record: { beat, seen, value, note }, been }: Way) {
    const c = this.#c;
    const [x, y] = been.at(-1)!;
    const half = CUBE / 2 + beat * 2;
    const corner = (side: number, up: number, near: number) => this.at(x + side * half, y + up * half, near * half);
    const ring = (up: number) => [corner(-1, up, -1), corner(1, up, -1), corner(1, up, 1), corner(-1, up, 1)] as const;
    const [floor, roof] = [ring(-1), ring(1)];
    // Its top, its front and its left side face the eye. What is behind it does not show through.
    c.beginPath();
    this.#line([roof[0], roof[1], roof[2], floor[2], floor[3], floor[0]], true);
    c.fillStyle = `rgb(8 9 10 / ${0.92 * seen})`;
    c.fill();
    c.beginPath();
    this.#line([floor[0], floor[1], floor[2]]);
    this.#line([floor[1], roof[1]]);
    this.#stroke(HOT, 0.28 * seen);
    for (const [face, light] of [[[...roof], 0.26], [[roof[3], roof[2], floor[2], floor[3]], 0.14], [[roof[0], roof[3], floor[3], floor[0]], 0.06]] as const) {
      c.beginPath();
      this.#line([...face], true);
      this.#fill(HOT, (light + 0.4 * beat) * seen);
      this.#stroke(HOT, seen, 1.25);
    }
    const [tx, ty] = this.at(x, y + half, 0);
    c.font = `500 ${Math.max(12, 15 * this.#size)}px "Geist Variable", system-ui, sans-serif`;
    c.textAlign = "center";
    c.fillStyle = `rgb(${HOT} / ${seen})`;
    c.fillText(note ? `${note} ${value}` : value, tx, ty - 20 * this.#size);
    c.textAlign = "left";
  }
}
