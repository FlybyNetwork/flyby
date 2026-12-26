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
const [HIGH, LOW] = [112, -112];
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

/** How a strip lies in the picture: from along it, up, and across it, to a spot. */
export interface View {
  at(x: number, y: number, z: number): Spot;
  /** How much larger than drawn things near the newest block are. */
  size: number;
  /** How far back a strip is seen. */
  far: number;
  flat?: boolean;
  /** Runs into the dark on the left and right, or not. */
  sides: boolean;
}

const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Seen from the side and above, without perspective. */
export function slanted(w: number, h: number, yaw = rad(-20), tilt = rad(33)): View {
  const size = Math.max(0.5, Math.min(1.35, w / 1440, h / 560));
  // The newest blocks stand at the right, with room for those to come.
  const [mx, my] = [w * (w < 700 ? 0.86 : 0.8), h * (w < 700 ? 0.4 : 0.42)];
  return {
    size, far: w / size / Math.cos(yaw), sides: true,
    at: (x, y, z) => [mx + (x * Math.cos(yaw) - z * Math.sin(yaw)) * size, my + ((x * Math.sin(yaw) + z * Math.cos(yaw)) * Math.sin(tilt) - y * Math.cos(tilt)) * size],
  };
}

/** Straight from the front: two tapes, one over the other. */
export function flat(w: number, h: number): View {
  const size = Math.max(0.55, Math.min(1.25, w / 1440, h / 480));
  const [mx, my] = [w * (w < 700 ? 0.9 : 0.8), h * 0.5];
  return { size, far: w / size, sides: true, flat: true, at: (x, y, z) => [mx + x * size, my + (z - y * 1.12) * size] };
}

/** From between the two layers, looking back along them. */
export function corridor(w: number, h: number): View {
  const size = Math.max(0.6, Math.min(1.6, w / 1100, h / 420));
  const deep = 330;
  return {
    size, far: 5200, sides: false,
    at: (x, y, z) => {
      const near = (deep / Math.max(40, deep * 0.72 - x)) * size;
      return [w * 0.5 + z * near * 2.1, h * 0.5 - y * near * 0.95];
    },
  };
}

export class Strips {
  readonly #c: CanvasRenderingContext2D;
  readonly #w: number;
  readonly #h: number;
  readonly #size: number;
  readonly #view: View;

  constructor(c: CanvasRenderingContext2D, w: number, h: number, view = slanted(w, h)) {
    [this.#c, this.#w, this.#h, this.#view, this.#size] = [c, w, h, view, view.size];
  }

  at(x: number, y: number, z: number) {
    return this.#view.at(x, y, z);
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
    this.#way(m);
    this.#blocks(m);
    if (m.record) this.#cube(m.record);
    if (!this.#view.sides) return;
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
    const far = this.#view.far * 1.2;
    this.#c.beginPath();
    for (const z of [-WIDE / 2 - 9, WIDE / 2 + 9]) this.#line([this.at(-far, y, z), this.at(this.#view.sides ? far : 200, y, z)]);
    this.#stroke(INK, alpha);
  }

  #blocks({ block, pace, changed }: Moment) {
    const c = this.#c;
    this.#rails(HIGH, 0.1);
    const now = Math.floor(block);
    // Whole columns move on as the newest one fills.
    const run = (block / ROWS) * PITCH;
    const kept = Math.min(1400, Math.ceil(this.#view.far / PITCH) * ROWS);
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
    const slid = (1 - glide(since, 0, SLIDE)) * WIDE;
    const inset = (WIDE - SLAB) / 2;
    const thick = 13;
    const many = Math.ceil(this.#view.far / WIDE) + 1;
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
      const [under, side, corner] = [this.at(x, LOW - thick, z + SLAB), this.at(x + SLAB, LOW - thick, z + SLAB), this.at(x + SLAB, LOW - thick, z)];
      this.#line([e, under, side, d]);
      this.#line([side, corner, b]);
      this.#stroke(INK, 0.16 + 0.3 * fresh);
      this.#number(`${(ledger - k + 1).toLocaleString("en")}`, x + 12, z + SLAB - 14, 0.42 + 0.5 * fresh);
    }
  }

  /** Text that lies in the strip. */
  #number(text: string, x: number, z: number, alpha: number) {
    const c = this.#c;
    const [from, along, across] = [this.at(x, LOW, z), this.at(x + 10, LOW, z), this.at(x, LOW, z + 10)];
    c.save();
    c.transform((along[0] - from[0]) / 10, (along[1] - from[1]) / 10, (across[0] - from[0]) / 10, (across[1] - from[1]) / 10, from[0], from[1]);
    c.font = '500 15px "Geist Mono Variable", monospace';
    c.fillStyle = `rgb(${INK} / ${alpha})`;
    c.fillText(text, 0, 0);
    c.restore();
  }

  #where({ up, down, along }: Flight) {
    const x = mix(-WIDE * 2.5, -WIDE / 2, along);
    return { x, y: mix(LOW + 26, HIGH + 58, up * (1 - down)) };
  }

  /** The line between the layers that a record follows. */
  #way({ record }: Moment) {
    if (!record?.seen) return;
    const c = this.#c;
    const { x, y } = this.#where(record);
    const moving = Math.sin(Math.PI * record.up) + Math.sin(Math.PI * record.down);
    c.beginPath();
    this.#line([this.at(x, LOW, 0), this.at(x, HIGH + 50, 0)]);
    c.setLineDash([2, 5]);
    this.#stroke(HOT, 0.28 * record.seen + 0.3 * moving);
    c.setLineDash([]);
    if (moving < 0.02) return;
    const tail = record.down > 0 ? 70 : -70;
    const [from, to] = [this.at(x, y + tail, 0), this.at(x, y, 0)];
    const shade = c.createLinearGradient(...from, ...to);
    shade.addColorStop(0, `rgb(${HOT} / 0)`);
    shade.addColorStop(1, `rgb(${HOT} / ${moving})`);
    c.beginPath();
    this.#line([from, to]);
    c.lineWidth = 1.5;
    c.strokeStyle = shade;
    c.stroke();
  }

  #cube(record: Flight) {
    if (!record.seen) return;
    const c = this.#c;
    const { x, y } = this.#where(record);
    const side = 34 + record.beat * 4;
    if (this.#view.flat) {
      const [cx, cy] = this.at(x, y, 0);
      const half = (side / 2) * this.#size;
      c.beginPath();
      c.rect(cx - half, cy - half, half * 2, half * 2);
      c.fillStyle = `rgb(8 9 10 / ${0.92 * record.seen})`;
      c.fill();
      this.#fill(HOT, (0.1 + 0.4 * record.beat) * record.seen);
      this.#stroke(HOT, 0.95 * record.seen, 1.25);
      this.#value(record, cx, cy - half - 10);
      return;
    }
    const [low, high] = [y - side / 2, y + side / 2];
    const ring = (y: number) => [this.at(x - side / 2, y, -side / 2), this.at(x + side / 2, y, -side / 2), this.at(x + side / 2, y, side / 2), this.at(x - side / 2, y, side / 2)];
    const [floor, roof] = [ring(low), ring(high)];
    // What is behind it does not show through.
    c.beginPath();
    this.#line([floor[3]!, floor[2]!, floor[1]!, roof[1]!, roof[0]!, roof[3]!], true);
    c.fillStyle = `rgb(8 9 10 / ${0.92 * record.seen})`;
    c.fill();
    c.beginPath();
    this.#line(roof, true);
    this.#fill(HOT, (0.1 + 0.4 * record.beat) * record.seen);
    c.beginPath();
    this.#line(roof, true);
    this.#line([roof[3]!, floor[3]!, floor[2]!, floor[1]!, roof[1]!]);
    this.#line([floor[2]!, roof[2]!]);
    this.#stroke(HOT, 0.95 * record.seen, 1.25);
    const [tx, ty] = this.at(x, high, 0);
    this.#value(record, tx, ty - 20 * this.#size);
  }

  #value({ value, seen }: Flight, x: number, y: number) {
    const c = this.#c;
    c.font = `500 ${Math.max(12, 15 * this.#size)}px "Geist Variable", system-ui, sans-serif`;
    c.textAlign = "center";
    c.fillStyle = `rgb(${HOT} / ${seen})`;
    c.fillText(value, x, y);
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
  return {
    up: glide(at, rises, above), down: glide(at, falls, lands), along: glide(at, above, falls),
    value: String(Math.floor(changes)), beat,
    seen: glide(at, 0.3, SLIDE) * (at > lands ? 1 - glide(at, lands + every * 0.45, lands + every * 0.8) : 1),
    upFor: at - above, downFor: at - falls,
  };
}
