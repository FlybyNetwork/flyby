// The two layers in fine lines: Stellar's ledgers below, the session's blocks running above, and a record
// that rises from one to the other and settles back. Everything follows from the moment it is given,
// so the same moment always looks the same, on the page and in a film.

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
  record?: Flight;
  /** Blocks with a change of the record. */
  changed(block: number): boolean;
}

/** A record's way: `up` and `down` go from 0 to 1. */
export interface Flight {
  up: number;
  down: number;
  /** The ledger it left Stellar in, once that has closed, and the one it came back in. */
  left?: number;
  home?: number;
  /** How far it has moved from the ledger that is open to `left`, or `home`, 0 to 1. */
  set: number;
  /** How far it has gone along the session, 0 to 1. */
  along: number;
  value: string;
  /** 1 right after a change, then falling to 0. */
  beat: number;
  seen: number;
}

const ROWS = 7;
const PITCH = 24;
const CELL = 18;
const WIDE = ROWS * PITCH;
const SLAB = 148;
const [YAW, TILT] = [(-20 * Math.PI) / 180, (33 * Math.PI) / 180];
const [HIGH, LOW] = [112, -112];
/** Where a record's middle is, on Stellar and on the session. */
const [REST, FLIES] = [LOW + 18, HIGH + 34];
const CUBE = 34;
const INK = "247 248 248";
const HOT = "253 218 36";
/** Seconds it takes the row of ledgers to move up by one. */
const SLIDE = 0.8;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const glide = (t: number, from: number, to: number) => {
  const k = clamp((t - from) / (to - from));
  return k * k * k * (k * (6 * k - 15) + 10);
};
const settle = (k: number) => 1 - (1 - clamp(k)) ** 4;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

type Spot = readonly [x: number, y: number];

/** A record in the picture: where it is, over which ledger it rose, and over which it comes down. */
interface Way {
  record: Flight;
  start: number;
  x: number;
  y: number;
  end?: number;
}

export class Strips {
  readonly #c: CanvasRenderingContext2D;
  readonly #w: number;
  readonly #h: number;
  readonly #size: number;
  /** How far back a strip is seen. */
  readonly #far: number;
  readonly #middle: Spot;

  constructor(c: CanvasRenderingContext2D, w: number, h: number) {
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
    const way = m.record?.seen ? this.#way(m, m.record) : undefined;
    if (way) this.#path(way, LOW, HIGH);
    if (way && way.y < HIGH) this.#cube(way);
    this.#blocks(m);
    if (way) this.#path(way, HIGH, Infinity);
    if (way && way.y >= HIGH) this.#cube(way);
    const [each, every] = [1000 / Math.max(1, m.pace), m.every];
    this.#name(HIGH, "Flyby session", m.pace > 3 ? `a block every ${each.toFixed(0)} ms` : "at rest");
    this.#name(LOW, "Stellar", `a ledger every ${every.toFixed(every < 9.95 ? 1 : 0)} s`);
    // Both ends run out into the dark.
    const fade = c.createLinearGradient(0, 0, this.#w, 0);
    for (const [at, dark] of [[0, 1], [0.24, 0], [0.9, 0], [1, 1]] as const) fade.addColorStop(at, `rgb(0 0 0 / ${dark})`);
    c.globalCompositeOperation = "destination-out";
    c.fillStyle = fade;
    c.fillRect(0, 0, this.#w, this.#h);
    c.globalCompositeOperation = "source-over";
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

  /** What a strip is, along the edge that no record passes. */
  #name(y: number, name: string, pace: string) {
    const tall = Math.max(19, 13 / this.#size);
    const font = (weight: number) => `${weight} ${tall}px "Geist Variable", system-ui, sans-serif`;
    const x = -WIDE * (this.#w < 700 ? 3.4 : 4.2);
    const z = y === HIGH ? -WIDE / 2 - 22 : WIDE / 2 + 18 + tall;
    const wide = this.#text(name, x, y, z, `rgb(${INK} / 0.95)`, font(500));
    if (this.#w >= 700) this.#text(pace, x + wide + tall * 0.6, y, z, `rgb(${INK} / 0.5)`, font(400));
  }

  /** Where a record is, and the two ledgers it goes between. */
  #way({ ledger, since }: Moment, record: Flight): Way {
    const slid = this.#slid(since);
    // Where a ledger lies: the open one at the right, those that closed to its left.
    const lies = (n: number) => Math.max(-this.#far * 1.1, (n - ledger - 1.5) * WIDE + slid);
    const open = -WIDE / 2;
    const { left, home, up, down, along, set } = record;
    const start = left === undefined ? open : mix(open, lies(left), home === undefined ? set : 1);
    const x = home === undefined ? mix(start, open, along) : mix(open, lies(home), set);
    return { record, start, x, y: mix(REST, FLIES, up * (1 - down)), end: down > 0 ? x : undefined };
  }

  /** The way it went, from the ledger it left, along the session, and down to the one it joins: the part between two heights. */
  #path({ record, start, x, y, end }: Way, from: number, to: number) {
    const c = this.#c;
    const { seen } = record;
    const between = (height: number) => Math.max(from, Math.min(to, height));
    const upright = (x: number, low: number, high: number) => between(low) < between(high) && this.#line([this.at(x, between(low), 0), this.at(x, between(high), 0)]);
    if (from === LOW) {
      this.#mark(start, record.left === undefined ? "Leaving" : "Left here", seen);
      if (end !== undefined) this.#mark(end, record.home === undefined ? "Returning" : "Back here", seen * glide(record.down, 0, 0.3));
    }
    c.beginPath();
    upright(start, LOW, end === undefined && record.along === 0 ? y : FLIES);
    if (record.up === 1 && to > FLIES) this.#line([this.at(start, FLIES, 0), this.at(x, FLIES, 0)]);
    if (end !== undefined) upright(x, y, FLIES);
    this.#stroke(HOT, 0.6 * seen, 1.25);
    if (end === undefined || record.down === 1) return;
    c.beginPath();
    upright(x, LOW, y);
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

  #cube({ record: { beat, seen, value }, x, y }: Way) {
    const c = this.#c;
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
    c.fillText(value, tx, ty - 20 * this.#size);
    c.textAlign = "left";
  }
}

/** A record that is only there to show the way: it leaves as one ledger closes, and is back as a later one does. */
export function example(ledger: number, since: number, every: number): Flight & { upFor: number; downFor: number } {
  const turns = Math.max(3, Math.ceil(12 / every) + 1);
  const all = turns * every;
  const at = (ledger % turns) * every + Math.min(since, every);
  const [rises, above] = [SLIDE + 0.1, SLIDE + 1.3];
  // One ledger to rest on Stellar at the end, with what it brought.
  const lands = all - every;
  const falls = lands - 1.1;
  const changes = Math.max(0, Math.min(falls, at) - above) / 0.12;
  const beat = at > above && at < falls ? Math.exp(-(changes % 1) * 2.2) : 0;
  const left = ledger - (ledger % turns);
  return {
    left, home: at >= lands ? left + turns - 1 : undefined, set: 1,
    up: glide(at, rises, above), down: glide(at, falls, lands), along: glide(at, above, falls),
    value: String(Math.floor(changes)), beat,
    seen: glide(at, 0.3, SLIDE) * (at > lands ? 1 - glide(at, lands + every * 0.45, lands + every * 0.8) : 1),
    upFor: at - above, downFor: at - falls,
  };
}
