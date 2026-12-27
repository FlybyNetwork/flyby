// A record flying by, drawn to scale: a block every 10 ms above, a ledger of Stellar every 5 s below, both around a planet.
// Everything follows from the time alone, so the picture never starts again.

const LEDGER = 5;
const ROWS = 10;
/** One round, from a lock to the next: up as a ledger closes, a commit in the next one, down in the one after. */
const ROUND = 2 * LEDGER;
const TURN = 0.95;
const COMMIT = 2.4;
const RELEASE = 6.1;
export const INK = "247 248 248";
export const HOT = "253 218 36";
/** From the edge of a lane to the middle of its name, and from there down to the feet of the letters. */
const NAME = 28;

type Spot = [x: number, y: number];

export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const ease = (x: number) => ((k) => k * k * k * (k * (k * 6 - 15) + 10))(clamp(x));
/** How high the record is at a moment, from 0 on Stellar to 1 on the session. */
const height = (t: number) => ((q) => ease(q / TURN) - ease((q - RELEASE) / TURN))(((t % ROUND) + ROUND) % ROUND);
/** Whether the record changed in a block: a few times a second while it is up. */
const changed = (n: number) => height(n / 100) > 0.999 && ((n * 2654435761) >>> 0) % 41 === 0;

export class Passage {
  readonly #canvas: HTMLCanvasElement;
  readonly #c: CanvasRenderingContext2D;
  #w = 0;
  #h = 0;
  #small = false;
  /** Pixels a second. */
  #speed = 60;
  /** From one layer to the other. */
  #gap = 150;
  /** Where the newest block is, from the left. */
  #head = 0;
  /** Where the top of the ledgers' circle is, and its radius. */
  #top = 0;
  #round = 0;

  /** `edge` is where text begins, from the left. */
  constructor(readonly box: HTMLElement, readonly edge: () => number) {
    this.#canvas = box.querySelector("canvas")!;
    this.#c = this.#canvas.getContext("2d")!;
    this.fit();
  }

  fit() {
    const [w, h, sharp] = [this.#canvas.clientWidth, this.#canvas.clientHeight, Math.min(2, devicePixelRatio)];
    [this.#canvas.width, this.#canvas.height] = [w * sharp, h * sharp];
    this.#c.setTransform(sharp, 0, 0, sharp, 0, 0);
    const small = w < 700;
    [this.#w, this.#h, this.#small] = [w, h, small];
    [this.#speed, this.#gap, this.#top] = small ? [36, 112, 196] : [60, 150, 235];
    this.#head = w * (small ? 0.8 : 0.74);
    this.#round = small ? w * 2 : Math.max(1500, w * 1.3);
    this.#name("session", this.#gap + this.#half + NAME);
    this.#name("stellar", -this.#half - NAME);
  }

  /** From along a lane, across it, and up, to a spot in the picture. */
  #at(x: number, z: number, up: number): Spot {
    const turn = Math.asin((this.#head - this.#w / 2) / this.#round) + x / this.#round;
    const far = this.#round + up - z;
    return [this.#w / 2 + far * Math.sin(turn), this.#top + this.#round - far * Math.cos(turn)];
  }

  get #cell() {
    return this.#speed / ROWS;
  }

  /** Half of a lane's width. */
  get #half() {
    return (ROWS * this.#cell) / 2;
  }

  /** Bends a layer's name along its lane, from the page's edge. */
  #name(id: string, up: number) {
    const layer = this.box.querySelector(`#${id}`)!;
    const far = this.#round + up;
    const [cx, cy] = [this.#w / 2, this.#top + this.#round];
    const mark = layer.querySelector("svg")!;
    const tall = this.#small ? 18 : 27;
    const wide = (tall * mark.viewBox.baseVal.width) / mark.viewBox.baseVal.height;
    const start = Math.asin((this.edge() - cx) / far);
    const middle = start + wide / 2 / far;
    const [x, y] = [cx + far * Math.sin(middle), cy - far * Math.cos(middle)];
    for (const [name, value] of Object.entries({ x: -wide / 2, y: -tall / 2, width: wide, height: tall })) mark.setAttribute(name, String(value));
    mark.parentElement!.setAttribute("transform", `translate(${x} ${y}) rotate(${(middle * 180) / Math.PI})`);
    const feet = far - (this.#small ? 4.5 : 6);
    const from = start + (wide + (this.#small ? 8 : 12)) / far;
    const spot = (turn: number) => `${cx + feet * Math.sin(turn)} ${cy - feet * Math.cos(turn)}`;
    layer.querySelector("path.arc")!.setAttribute("d", `M${spot(from)}A${feet} ${feet} 0 0 1 ${spot(from + 320 / feet)}`);
  }

  #trace(spots: Spot[], close = false) {
    spots.forEach(([x, y], i) => (i ? this.#c.lineTo(x, y) : this.#c.moveTo(x, y)));
    if (close) this.#c.closePath();
  }

  /** A piece of a lane, whose long sides follow the curve. */
  #piece(x: number, wide: number, z: number, deep: number, up: number) {
    const parts = wide > 20 ? 14 : 1;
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

  /** The picture at a moment, in seconds. */
  draw(now: number) {
    const c = this.#c;
    c.clearRect(0, 0, this.#w, this.#h);
    c.lineJoin = c.lineCap = "round";
    const seconds = (this.#head * 1.25) / this.#speed + 3;
    this.#planet(now);
    for (const up of [0, this.#gap]) {
      for (const z of [-this.#half - 7, this.#half + 7]) this.#circle(z, up, 0.09);
    }
    this.#ledgers(now, seconds);
    this.#blocks(now, seconds);
    this.#path(now, seconds);
    this.#fade();
  }

  #circle(z: number, up: number, alpha: number) {
    this.#c.beginPath();
    this.#trace(Array.from({ length: 81 }, (_, i) => this.#at(-this.#head * 1.4 + (i / 80) * this.#w * 2, z, up)));
    this.#stroke(INK, alpha);
  }

  #blocks(now: number, seconds: number) {
    const c = this.#c;
    const newest = Math.floor(now * 100);
    const first = Math.floor(Math.max(0, now - seconds) * 10) * 10;
    const fresh = newest - 130;
    const gap = this.#cell * 0.26;
    const cell = (n: number) => {
      const x = (Math.floor(n / ROWS) / 10 - now) * this.#speed;
      this.#piece(x + gap / 2, this.#cell - gap, (n % ROWS) * this.#cell - this.#half + gap / 2, this.#cell - gap, this.#gap);
    };
    c.beginPath();
    for (let n = first; n < fresh; n++) if (!changed(n)) cell(n);
    this.#fill(INK, 0.13);
    for (let n = Math.max(first, fresh); n < newest; n++) {
      if (changed(n)) continue;
      c.beginPath();
      cell(n);
      this.#fill(INK, 0.13 + 0.8 * Math.exp((n - now * 100) / 28));
    }
    c.beginPath();
    for (let n = first; n < newest; n++) if (changed(n)) cell(n);
    this.#fill(HOT, 0.95);
  }

  #ledgers(now: number, seconds: number) {
    const c = this.#c;
    const open = Math.floor(now / LEDGER);
    const gap = 4;
    const [wide, deep] = [LEDGER * this.#speed, 2 * this.#half];
    for (let n = Math.floor((now - seconds) / LEDGER); n <= open + 1; n++) {
      const x = (n * LEDGER - now) * this.#speed;
      const isClosed = n < open;
      const fresh = isClosed ? Math.exp(-(now - (n + 1) * LEDGER) * 1.6) : 0;
      c.beginPath();
      this.#piece(x + gap, wide - 2 * gap, -this.#half, deep, 0);
      this.#fill(INK, isClosed ? 0.035 + 0.16 * fresh : 0.008);
      this.#stroke(INK, isClosed ? 0.3 + 0.6 * fresh : 0.1);
      // The open one fills as the time goes.
      if (n !== open || -x <= gap + 1) continue;
      c.beginPath();
      this.#piece(x + gap, Math.min(-x, wide - gap) - gap, -this.#half, deep, 0);
      this.#fill(INK, 0.07);
      this.#stroke(INK, 0.6);
    }
  }

  /** Where the record is at a moment. */
  #spot(t: number, now: number, h = height(t)) {
    return this.#at((t - now) * this.#speed, 0, h * this.#gap);
  }

  #path(now: number, seconds: number) {
    const c = this.#c;
    const from = now - seconds;
    const way: Spot[] = [];
    for (let t = from; t < now; t += 0.025) way.push(this.#spot(t, now));
    c.beginPath();
    this.#trace([...way, this.#spot(now, now)]);
    this.#stroke(HOT, 0.95, 1.5);
    for (let k = Math.floor(from / ROUND); k * ROUND < now; k++) {
      const start = k * ROUND;
      // A commit drops a copy straight down to Stellar, while the record stays up.
      const sent = now - start - COMMIT;
      if (sent > 0) {
        const low = this.#spot(start + COMMIT, now, 1 - ease(sent / TURN));
        c.beginPath();
        this.#trace([this.#spot(start + COMMIT, now, 1), low]);
        this.#stroke(HOT, 0.95, 1.5);
        this.#copy(low, sent);
      }
      this.#word("Lock", start + TURN / 2, now);
      this.#word("Commit", start + COMMIT, now);
      this.#word("Release", start + RELEASE + TURN / 2, now);
    }
    this.#record(now);
  }

  /** Beside the line that it says something about. */
  #word(word: string, at: number, now: number) {
    const seen = ease((now - at) / 0.6);
    if (!seen) return;
    const [x, y] = this.#spot(at, now, 0.5);
    this.#c.font = `550 ${this.#small ? 12 : 15}px "Geist Variable", system-ui, sans-serif`;
    this.#c.fillStyle = `rgb(${INK} / ${0.92 * seen})`;
    this.#c.fillText(word, x + (this.#small ? 11 : word === "Commit" ? 14 : 22), y + 5);
  }

  #copy([x, y]: Spot, sent: number) {
    const c = this.#c;
    const flash = sent > TURN ? Math.exp((TURN - sent) * 2.5) : 0;
    if (flash > 0.02) {
      c.beginPath();
      c.arc(x, y, 5 + 16 * (1 - flash), 0, 7);
      this.#stroke(HOT, 0.7 * flash);
    }
    c.beginPath();
    c.arc(x, y, this.#small ? 3.5 : 4.5, 0, 7);
    c.fillStyle = "#08090a";
    c.fill();
    this.#stroke(HOT, clamp(sent * 8), 1.5);
  }

  #record(now: number) {
    const c = this.#c;
    let since = 0;
    while (since < 60 && !changed(Math.floor(now * 100) - since)) since++;
    const beat = Math.exp(-since / 12);
    const [[x, y], [bx, by]] = [this.#spot(now, now), this.#spot(now - 0.02, now)];
    const half = (this.#small ? 6.5 : 9) + beat;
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

  /** Fine circles below the ledgers, turning with them. */
  #planet(now: number) {
    const low = this.#half + 7;
    for (let i = 1; i < 9; i++) this.#circle(low + i * i * 3.4 + i * 14, 0, 0.1 * (1 - i / 10));
    for (let x = -this.#head * 1.3 - ((now * this.#speed) % this.#speed); x < this.#w; x += this.#speed) {
      this.#c.beginPath();
      this.#trace([this.#at(x, low, 0), this.#at(x, low + 330, 0)]);
      this.#stroke(INK, 0.045);
    }
  }

  /** The ends and the depth run out into the dark. */
  #fade() {
    const c = this.#c;
    const across = c.createLinearGradient(0, 0, this.#w, 0);
    across.addColorStop(0, "#000");
    across.addColorStop(clamp((this.#small ? 60 : 240) / this.#w), "transparent");
    across.addColorStop(clamp((this.#head + 60) / this.#w), "transparent");
    across.addColorStop(1, "#000");
    const down = c.createLinearGradient(0, this.#h * 0.55, 0, this.#h);
    down.addColorStop(0, "transparent");
    down.addColorStop(1, "#000");
    c.globalCompositeOperation = "destination-out";
    for (const dark of [across, down]) {
      c.fillStyle = dark;
      c.fillRect(0, 0, this.#w, this.#h);
    }
    c.globalCompositeOperation = "source-over";
  }
}
