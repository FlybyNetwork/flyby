// A shot's kick as a body takes it, on the first-person gun's own beat. Each shot pushes two springs: a slow one, which a
// held burst climbs on once and rides, and a quick one, which rises and falls with every round. Solved exactly, so every
// picture rate draws one move.
/** Peaks of a single shot: degrees of muzzle and mm back toward the shoulder, each held through a burst and with the round,
 *  and mm the chest turns that shoulder back with the round. */
type Peaks = readonly [climb: number, beat: number, held: number, jolt: number, give: number];
/** `swing`, per second: pi over the time between rounds, so the quick part is back through level as the next one goes. */
/** `vary`: the share by which one round's kick is more or less than the next's. */
type Kick = { swing: number; vary: number; hip: Peaks; aimed: Peaks };
const BODY_KICK: Record<string, Kick> = {
  // More than its first-person gun moves, or a watcher five metres off sees a flash on a still man: each round lifts the
  // muzzle off the line and lets it back, and the shoulder takes the push.
  warden: { swing: 35, vary: 0.15, hip: [0, 1.65, 1, 24, 12], aimed: [0, 1.1, 1, 24, 12] },
};
const HELD = [13, 1] as const,
  FADE = 20;

class Spring {
  at = 0;
  private speed = 0;
  constructor(
    private fade: number,
    public swing: number,
  ) {}
  /** As much speed as takes it from rest to `peak`. */
  push(peak: number) {
    const { fade, swing } = this,
      top = Math.atan(swing / fade);
    this.speed += (peak * swing) / (Math.exp((-fade * top) / swing) * Math.sin(top));
  }
  step(dt: number) {
    const { fade, swing, at } = this,
      left = Math.exp(-fade * dt),
      cos = Math.cos(swing * dt) * left,
      sin = Math.sin(swing * dt) * left,
      lead = this.speed + fade * at;
    this.at = at * cos + (lead / swing) * sin;
    this.speed = lead * cos - swing * at * sin - fade * this.at;
  }
  clear() {
    this.at = this.speed = 0;
  }
}

export class BodyKick {
  private springs = [
    new Spring(...HELD),
    new Spring(FADE, 52),
    new Spring(...HELD),
    new Spring(FADE, 52),
    new Spring(FADE, 52),
  ] as const;
  private since = Infinity;
  /** Degrees of muzzle rise held through a burst, and with each round. */
  get climb() {
    return this.springs[0].at;
  }
  get beat() {
    return this.springs[1].at;
  }
  /** The same two of the way back, mm. */
  get held() {
    return this.springs[2].at;
  }
  get jolt() {
    return this.springs[3].at;
  }
  /** The chest's turn, mm of shoulder. */
  get give() {
    return this.springs[4].at;
  }

  /** A round fired, told once the picture it falls in is posed: that one still shows the gun that fired it, as the
   *  first-person view does, and the next shows the kick. Rounds told closer than the gun fires (in one picture of a slow
   *  machine, after a stall) are taken a beat apart, as they left it: each counts, and they stand no higher than
   *  a burst. `round`, its number, sets its size: the same number, the same kick. */
  shot(id: string | undefined, aimed: boolean, round: number) {
    const kick = id && BODY_KICK[id];
    if (!kick) return;
    const beat = Math.PI / kick.swing;
    if (this.since < beat * 0.75) this.step(beat - this.since);
    this.since = 0;
    for (const i of [1, 3, 4]) this.springs[i].swing = kick.swing;
    const size = 1 + kick.vary * (2 * ((round * 0.618034) % 1) - 1);
    this.springs.forEach((s, i) => s.push(size * kick[aimed ? "aimed" : "hip"][i]));
  }

  step(dt: number) {
    this.since += dt;
    for (const s of this.springs) s.step(dt);
  }

  clear() {
    this.since = Infinity;
    for (const s of this.springs) s.clear();
  }
}
