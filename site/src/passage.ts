// One record between two layers, drawn to scale: a block every 10 ms above, a ledger every 5 s below.
// Everything follows from the time alone, so the picture never starts again.

const LEDGER = 5;
const ROWS = 10;
/** One round, from a lock to the next: up as a ledger closes, a commit in the next one, down in the one after. */
const ROUND = 2 * LEDGER;
const TURN = 0.95;
const COMMIT = 2.4;
const RELEASE = 6.1;
const INK = "247 248 248";
const HOT = "253 218 36";

type Spot = [x: number, y: number];
export type Kind = "lanes" | "lines" | "depth" | "horizon";

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => ((k) => k * k * k * (k * (k * 6 - 15) + 10))(clamp(x));
/** How high the record is at a moment, from 0 on Stellar to 1 on the session. */
const height = (t: number) => ((q) => ease(q / TURN) - ease((q - RELEASE) / TURN))(((t % ROUND) + ROUND) % ROUND);
/** Whether the record changed in a block: a few times a second while it is up. */
const changed = (n: number) => height(n / 100) > 0.999 && ((n * 2654435761) >>> 0) % 41 === 0;

export class Passage {
  readonly #c: CanvasRenderingContext2D;
  #w = 0;
  #h = 0;
  /** Pixels a second. */
  #speed = 60;
  /** From one layer to the other. */
  #gap = 150;
  #head = 0;
  #base = 0;
  #at: (x: number, z: number, h: number) => Spot = () => [0, 0];
  /** Room in the middle of a lane for the record. */
  #channel = 0;

  constructor(readonly canvas: HTMLCanvasElement, readonly kind: Kind, readonly labels: { session: HTMLElement; stellar: HTMLElement }, readonly edge: () => number) {
    this.#c = canvas.getContext("2d")!;
    this.fit();
  }

  fit() {
    const [w, h, sharp] = [this.canvas.clientWidth, this.canvas.clientHeight, Math.min(2, devicePixelRatio)];
    [this.canvas.width, this.canvas.height] = [w * sharp, h * sharp];
    this.#c.setTransform(sharp, 0, 0, sharp, 0, 0);
    [this.#w, this.#h] = [w, h];
    const small = w < 700;
    const { kind } = this;
    this.#speed = small ? 36 : kind === "depth" ? 78 : 60;
    this.#head = w * (small ? 0.8 : kind === "depth" ? 0.76 : 0.74);
    this.#channel = kind === "lanes" ? (small ? 12 : 18) : 0;
    if (kind === "depth") {
      const [yaw, tilt] = [(-20 * Math.PI) / 180, (33 * Math.PI) / 180];
      this.#gap = small ? 140 : 205;
      this.#base = h * (small ? 0.66 : 0.52);
      this.#at = (x, z, up) => [this.#head + x * Math.cos(yaw) - z * Math.sin(yaw), this.#base + (x * Math.sin(yaw) + z * Math.cos(yaw)) * Math.sin(tilt) - up * Math.cos(tilt)];
    } else if (kind === "horizon") {
      const round = Math.max(1500, w * 1.3);
      const start = Math.asin((this.#head - w / 2) / round);
      this.#gap = small ? 110 : 150;
      this.#base = small ? 190 : 235;
      this.#at = (x, z, up) => {
        const [turn, far] = [start + x / round, round + up - z];
        return [w / 2 + far * Math.sin(turn), this.#base + round - far * Math.cos(turn)];
      };
    } else {
      this.#gap = small ? 130 : 170;
      this.#base = h / 2 + this.#gap / 2 + (small ? 14 : 0);
      this.#at = (x, z, up) => [this.#head + x, this.#base + z - up];
    }
    this.#place(this.labels.session, this.#gap);
    this.#place(this.labels.stellar, 0);
    this.draw(performance.now() / 1000);
  }

  get #cell() {
    return this.#speed / ROWS;
  }

  /** Half of a lane's width. */
  get #half() {
    return this.kind === "lines" ? 0 : (ROWS * this.#cell + this.#channel) / 2;
  }

  /** Puts a layer's name at the page's edge, along its line. */
  #place(label: HTMLElement, up: number) {
    const small = this.#w < 700;
    const inline = !small && (this.kind === "lanes" || this.kind === "lines");
    // Above the session and below Stellar, so that the record never crosses a name.
    const z = inline ? 0 : (up ? -1 : 1) * (this.#half + (small ? 24 : 28) + (this.kind === "depth" && !up ? 10 : 0));
    let [from, to] = [-3 * this.#w, this.#w];
    for (let i = 0; i < 40; i++) {
      const middle = (from + to) / 2;
      if (this.#at(middle, z, up)[0] < this.edge()) from = middle;
      else to = middle;
    }
    const [o, along, across] = [this.#at(from, z, up), this.#at(from + 1, z, up), this.#at(from, z + 1, up)];
    label.style.transform = `matrix(${along[0] - o[0]}, ${along[1] - o[1]}, ${across[0] - o[0]}, ${across[1] - o[1]}, ${o[0]}, ${o[1]}) translateY(-50%)`;
  }

  #trace(spots: Spot[], close = false) {
    spots.forEach(([x, y], i) => (i ? this.#c.lineTo(x, y) : this.#c.moveTo(x, y)));
    if (close) this.#c.closePath();
  }

  /** A piece of a lane, whose long sides follow its curve. */
  #piece(x: number, wide: number, z: number, deep: number, up: number) {
    const parts = this.kind === "horizon" && wide > 20 ? 14 : 1;
    const side = (z: number) => Array.from({ length: parts + 1 }, (_, i) => this.#at(x + (wide * i) / parts, z, up));
    this.#trace([...side(z), ...side(z + deep).reverse()], true);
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

  draw(now: number) {
    const c = this.#c;
    c.clearRect(0, 0, this.#w, this.#h);
    c.lineJoin = c.lineCap = "round";
    const seconds = (this.#head * 1.25) / this.#speed + 3;
    if (this.kind === "horizon") this.#planet(now);
    this.#rail(0);
    this.#ledgers(now, seconds);
    if (this.kind === "depth") this.#path(now, seconds, false);
    this.#rail(this.#gap);
    this.#blocks(now, seconds);
    this.#path(now, seconds, true);
    this.#fade();
  }

  #rail(up: number) {
    this.#c.beginPath();
    for (const z of this.kind === "lines" ? [0] : [-this.#half - 7, this.#half + 7]) this.#trace(Array.from({ length: 61 }, (_, i) => this.#at(-this.#head * 1.4 + (i / 60) * this.#w * 2.1, z, up)));
    this.#stroke(INK, this.kind === "lines" ? 0.22 : 0.09);
  }

  #blocks(now: number, seconds: number) {
    const c = this.#c;
    const newest = Math.floor(now * 100);
    const first = Math.floor(Math.max(0, now - seconds) * 10) * 10;
    if (this.kind === "lines") {
      for (let n = first; n <= newest; n += ROWS) {
        const age = now - n / 100;
        const [x, y] = this.#at(-age * this.#speed, 0, this.#gap);
        const high = 3 + 8 * Math.exp(-age * 7);
        c.beginPath();
        this.#trace([[x, y - high], [x, y + high]]);
        this.#stroke(INK, 0.2 + 0.7 * Math.exp(-age * 3));
      }
      return;
    }
    const gap = this.#cell * 0.26;
    const place = (n: number) => {
      const row = n % ROWS;
      return [(Math.floor(n / ROWS) / 10 - now) * this.#speed, row * this.#cell - this.#half + (row >= ROWS / 2 ? this.#channel : 0)] as const;
    };
    const cell = (n: number) => {
      const [x, z] = place(n);
      this.#piece(x + gap / 2, this.#cell - gap, z + gap / 2, this.#cell - gap, this.#gap);
    };
    const fresh = newest - 130;
    c.beginPath();
    for (let n = first; n < fresh; n++) if (!changed(n)) cell(n);
    this.#fill(INK, 0.13);
    c.beginPath();
    for (let n = first; n < newest; n++) if (changed(n)) cell(n);
    this.#fill(HOT, 0.95);
    for (let n = Math.max(first, fresh); n < newest; n++) {
      if (changed(n)) continue;
      c.beginPath();
      cell(n);
      this.#fill(INK, 0.13 + 0.8 * Math.exp((n - now * 100) / 28));
    }
  }

  #ledgers(now: number, seconds: number) {
    const c = this.#c;
    const open = Math.floor(now / LEDGER);
    for (let n = Math.floor((now - seconds) / LEDGER); n <= open + 1; n++) {
      const x = (n * LEDGER - now) * this.#speed;
      const wide = LEDGER * this.#speed;
      const fresh = n < open ? Math.exp(-(now - (n + 1) * LEDGER) * 1.6) : 0;
      if (this.kind === "lines") {
        const [px, py] = this.#at(x, 0, 0);
        if (n > open) continue;
        const flash = Math.exp(-(now - n * LEDGER) * 1.6);
        c.beginPath();
        c.arc(px, py, 5 + 9 * (1 - flash) * (flash > 0.02 ? 1 : 0), 0, 7);
        this.#stroke(INK, 0.5 * flash);
        c.beginPath();
        c.arc(px, py, 5, 0, 7);
        c.fillStyle = "#08090a";
        c.fill();
        this.#stroke(INK, 0.5 + 0.5 * flash, 1.25);
        continue;
      }
      const gap = 4;
      const deep = 2 * this.#half;
      const solid = this.kind === "depth" ? 12 : 0;
      c.beginPath();
      this.#piece(x + gap, wide - 2 * gap, -this.#half, deep, 0);
      this.#fill(INK, n < open ? 0.035 + 0.16 * fresh : 0.008);
      this.#stroke(INK, n < open ? 0.3 + 0.6 * fresh : 0.1);
      if (solid && n < open) {
        const [a, b, d] = [this.#at(x + gap, -this.#half, 0), this.#at(x + gap, this.#half, 0), this.#at(x + wide - gap, this.#half, 0)];
        const under = ([px, py]: Spot): Spot => [px, py + solid];
        c.beginPath();
        this.#trace([a, under(a), under(b), under(d), d]);
        this.#trace([b, under(b)]);
        this.#stroke(INK, 0.17 + 0.3 * fresh);
      }
      // The open one fills as the time goes.
      if (n === open && -x > gap + 1) {
        c.beginPath();
        this.#piece(x + gap, Math.min(-x, wide - gap) - gap, -this.#half, deep, 0);
        this.#fill(INK, 0.07);
        this.#stroke(INK, 0.6);
      }
    }
  }

  /** Where the record is at a moment, a little above a layer that is seen from the side. */
  #spot(t: number, now: number, h = height(t)): Spot {
    return this.#at((t - now) * this.#speed, 0, h * this.#gap + (this.kind === "depth" ? 20 : 0));
  }

  #path(now: number, seconds: number, over: boolean) {
    const c = this.#c;
    const depth = this.kind === "depth";
    const from = now - seconds;
    // What goes through the blocks is hidden by them as far as it is below.
    const isSeen = (h: number) => !depth || (over ? h * this.#gap + 20 >= this.#gap : h * this.#gap + 20 <= this.#gap);
    c.beginPath();
    let on = false;
    for (let t = from; t < now; t += 0.025) {
      const h = height(t);
      if (!isSeen(h)) {
        on = false;
        continue;
      }
      const [x, y] = this.#spot(t, now, h);
      if (on) c.lineTo(x, y);
      else c.moveTo(x, y);
      on = true;
    }
    if (on) c.lineTo(...this.#spot(now, now));
    this.#stroke(HOT, 0.95, 1.5);
    for (let k = Math.floor(from / ROUND); k * ROUND < now; k++) {
      const start = k * ROUND;
      // A commit drops a copy straight down to Stellar, while the record stays up.
      const sent = now - start - COMMIT;
      if (sent > 0) {
        c.beginPath();
        on = false;
        const down = (t: number) => 1 - ease(t / TURN);
        for (let h = 1; h >= down(sent) - 0.001; h -= 0.01) {
          if (!isSeen(h)) {
            on = false;
            continue;
          }
          const [x, y] = this.#spot(start + COMMIT, now, h);
          if (on) c.lineTo(x, y);
          else c.moveTo(x, y);
          on = true;
        }
        this.#stroke(HOT, 0.95, 1.5);
        if (!depth || !over || sent < TURN / 2) this.#copy(this.#spot(start + COMMIT, now, down(sent)), clamp(sent * 8), Math.exp(-Math.max(0, sent - TURN) * 2.5) * (sent > TURN ? 1 : 0));
      }
      if (over) for (const [at, word] of [[0, "Lock"], [COMMIT, "Commit"], [RELEASE, "Release"]] as const) this.#word(word, start + at, now);
    }
    if (!depth || over === height(now) > 0.5) this.#record(now);
  }

  #word(word: string, at: number, now: number) {
    const seen = ease((now - at - 0.25) / 0.6);
    if (!seen) return;
    const c = this.#c;
    const small = this.#w < 700;
    const [x, y] = this.#spot(word === "Commit" ? at : at + TURN / 2, now, this.kind === "depth" ? 0.4 : 0.5);
    c.font = `550 ${small ? 12 : 15}px "Geist Variable", system-ui, sans-serif`;
    c.fillStyle = `rgb(${INK} / ${0.92 * seen})`;
    c.fillText(word, x + (word === "Commit" ? 12 : small ? 13 : 24), y + 5);
  }

  #copy([x, y]: Spot, seen: number, flash: number) {
    const c = this.#c;
    if (flash > 0.02) {
      c.beginPath();
      c.arc(x, y, 5 + 16 * (1 - flash), 0, 7);
      this.#stroke(HOT, 0.7 * flash);
    }
    c.beginPath();
    c.arc(x, y, 4.5, 0, 7);
    c.fillStyle = "#08090a";
    c.fill();
    this.#stroke(HOT, seen, 1.5);
  }

  #record(now: number) {
    const c = this.#c;
    const beat = Math.exp(-(((now * 100) | 0) - this.#last(now)) / 12);
    if (this.kind === "depth") {
      const [h, half] = [height(now) * this.#gap + 20, 15];
      const at = (side: number, up: number, near: number) => this.#at(side * half, near * half, h + up * half);
      const ring = (up: number) => [at(-1, up, -1), at(1, up, -1), at(1, up, 1), at(-1, up, 1)];
      const [floor, roof] = [ring(-1), ring(1)] as [Spot[], Spot[]];
      c.beginPath();
      this.#trace([roof[0]!, roof[1]!, roof[2]!, floor[2]!, floor[3]!, floor[0]!], true);
      c.fillStyle = "#08090a";
      c.fill();
      for (const [face, light] of [[roof, 0.3], [[roof[3]!, roof[2]!, floor[2]!, floor[3]!], 0.16], [[roof[0]!, roof[3]!, floor[3]!, floor[0]!], 0.07]] as const) {
        c.beginPath();
        this.#trace([...face], true);
        this.#fill(HOT, light + 0.35 * beat);
        this.#stroke(HOT, 1, 1.25);
      }
      return;
    }
    const [x, y] = this.#spot(now, now);
    const [bx, by] = this.#spot(now - 0.02, now, height(now));
    const half = (this.#w < 700 ? 7 : 9) + beat;
    c.save();
    c.translate(x, y);
    c.rotate(Math.atan2(y - by, x - bx));
    c.beginPath();
    c.roundRect(-half, -half, 2 * half, 2 * half, 4);
    c.fillStyle = "#08090a";
    c.fill();
    this.#fill(HOT, 0.22 + 0.6 * beat);
    this.#stroke(HOT, 1, 1.5);
    c.restore();
  }

  /** The last block with a change. */
  #last(now: number) {
    const n = Math.floor(now * 100);
    for (let k = 0; k < 80; k++) if (changed(n - k)) return n - k;
    return n - 80;
  }

  /** Fine circles below the ledgers, turning with them. */
  #planet(now: number) {
    const c = this.#c;
    for (let i = 1; i < 9; i++) {
      c.beginPath();
      this.#trace(Array.from({ length: 81 }, (_, k) => this.#at(-this.#head * 1.3 + (k / 80) * this.#w * 1.7, this.#half + 7 + i * i * 3.4 + i * 14, 0)));
      this.#stroke(INK, 0.1 * (1 - i / 10));
    }
    const step = this.#speed;
    for (let x = -this.#head * 1.3 - ((now * this.#speed) % step); x < this.#w; x += step) {
      c.beginPath();
      this.#trace([this.#at(x, this.#half + 7, 0), this.#at(x, this.#half + 330, 0)]);
      this.#stroke(INK, 0.045);
    }
  }

  /** Both ends run out into the dark, and what lies under the names. */
  #fade() {
    const c = this.#c;
    const small = this.#w < 700;
    const inline = !small && (this.kind === "lanes" || this.kind === "lines");
    const start = inline ? this.edge() + 178 : 0;
    const across = c.createLinearGradient(0, 0, this.#w, 0);
    across.addColorStop(0, "#000");
    across.addColorStop(clamp(start / this.#w), "#000");
    across.addColorStop(clamp((start + (small ? 60 : 240)) / this.#w), "transparent");
    across.addColorStop(clamp((this.#head + 60) / this.#w), "transparent");
    across.addColorStop(1, "#000");
    c.globalCompositeOperation = "destination-out";
    c.fillStyle = across;
    c.fillRect(0, 0, this.#w, this.#h);
    if (this.kind === "horizon") {
      const down = c.createLinearGradient(0, this.#h * 0.55, 0, this.#h);
      down.addColorStop(0, "transparent");
      down.addColorStop(1, "#000");
      c.fillStyle = down;
      c.fillRect(0, 0, this.#w, this.#h);
    }
    c.globalCompositeOperation = "source-over";
  }
}
