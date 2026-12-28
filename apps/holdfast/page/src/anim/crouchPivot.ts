// A planted foot keeps its heading as the upper body follows the view.
// Hand support from one foot to the other before the knees wind up.
export class CrouchPivot {
  readonly offset = [0, 0];
  readonly lift = [0, 0];
  private last?: number;
  private side = -1;
  private elapsed = 0;
  private duration = 0;
  private from = 0;
  private to = 0;
  private speed = 0;
  private run = 0;
  private quiet = 0;
  private window = 0;
  private next = -1;

  reset() {
    this.last = undefined;
    this.side = this.next = -1;
    this.speed = this.run = this.quiet = this.window = 0;
    this.offset.fill(0);
    this.lift.fill(0);
  }

  update(dt: number, yaw: number, still: boolean) {
    const diff = yaw - (this.last ?? yaw);
    const delta = Math.atan2(Math.sin(diff), Math.cos(diff));
    this.last = yaw;
    if (!still) {
      this.next = this.side = -1;
      this.speed = this.run = this.quiet = this.window = 0;
      const fade = Math.max(0, 1 - dt * 16);
      for (let k = 0; k < 2; k++) {
        this.offset[k] *= fade;
        this.lift[k] *= fade;
        if (Math.abs(this.offset[k]) < 0.001) this.offset[k] = 0;
        if (this.lift[k] < 0.0001) this.lift[k] = 0;
      }
      return;
    }
    // Bound wind-up on a fast mouse reversal. At low angular speeds
    // keep the boot stationary on the ground until a reset is needed.
    // Mouse events and display ticks follow different clocks. Integrate
    // travel over time so a frame between reports is not a stop.
    const seconds = Math.max(0.001, dt);
    this.quiet += seconds;
    if (delta !== 0) {
      const interval = Math.min(this.quiet, Math.max(0.01, seconds));
      this.window = Math.min(0.045, this.window + interval);
      this.speed += (delta / interval - this.speed) * Math.min(1, interval / this.window);
      this.quiet = 0;
      this.run = Math.max(-1, Math.min(1, this.run + delta));
    } else if (this.quiet > 0.012) {
      this.window = this.speed = this.run = 0;
    }
    const speed = this.speed;
    const bound = (a: number) => Math.max(-0.57, Math.min(0.57, a));
    for (let k = 0; k < 2; k++) {
      this.offset[k] = bound(this.offset[k] - delta);
      this.lift[k] = 0;
    }
    if (this.side < 0) {
      const [l, r] = this.offset;
      const preferred = this.next < 0 ? (delta > 0 ? 1 : 0) : this.next;
      const k = Math.abs(this.offset[preferred]) >= 0.22 ? preferred : 1 - preferred;
      // Begin the first step earlier on a spin. The supporting foot
      // still has to hold until the other one reaches the floor.
      if (Math.max(Math.abs(l), Math.abs(r)) < Math.min(0.29, Math.max(0.1, 0.43 - 0.055 * Math.abs(speed)))) return;
      this.side = k;
      this.elapsed = 0;
      this.duration = Math.max(0.094, Math.min(0.275 - 0.038 * Math.abs(speed), 0.49 / Math.abs(speed)));
      this.from = this.offset[k];
      this.to = Math.max(-0.92, Math.min(0.92, speed * this.duration * 1.65));
    } else {
      this.from -= delta;
      this.to -= delta;
    }
    const t = Math.min(1, (this.elapsed += dt) / this.duration);
    const h = Math.sin(Math.PI * t);
    // An initial flick plants on the new facing. Only a sustained
    // turn needs a landing ahead of the view to support the next step.
    const lead = Math.min(1, Math.max(0, (Math.abs(this.run) - 0.48) / 0.24, (Math.abs(speed) - 6.5) * 0.8));
    const to = this.to * lead;
    this.offset[this.side] = bound(this.from + (to - this.from) * t * t * (3 - 2 * t));
    this.lift[this.side] = 0.045 * h * h;
    if (t === 1) {
      this.next = 1 - this.side;
      this.side = -1;
    }
  }
}
