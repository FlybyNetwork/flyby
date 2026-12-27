import * as T from "three/webgpu";
import { swimClip, type Swimming } from "./bodyModes.ts";

// Display samples can omit bottom contact. Grounded is also true out
// in deep water, so only explicit contact settles the stroke.
interface WaterSample {
  swimVertical?: number;
  swimFloor?: boolean;
  swim?: Swimming;
  forward?: number;
  lateral?: number;
}

// Shared foreground weights. The first-person view needs the
// hand stroke even when a different controller drives the body.
export class SwimReach {
  active = false;
  rise = 0;
  bottom = 0;
  sweep = 0;
  pull = 0;
  protected blend = 0;

  reset() {
    this.active = false;
    this.rise = this.bottom = this.sweep = this.pull = this.blend = 0;
  }

  follow(dt: number, sample: WaterSample, immediate = false) {
    const v = Number.isFinite(sample.swimVertical) ? sample.swimVertical! : 0;
    this.active ||= Number.isFinite(sample.swimVertical) || sample.swimFloor !== undefined;
    if (!this.active) return 0;
    const blend = (this.blend = immediate ? 1 : 1 - Math.exp(-Math.max(0, dt) * 9));
    // The short forward pull and the diagonal recovery project into
    // the same screen area as the carrying hand. Open only those two
    // strokes in the foreground and ease through direction changes.
    if (sample.swim && sample.lateral !== undefined) {
      const clip = swimClip(sample.swim, sample.forward ?? 0, sample.lateral);
      this.sweep += (Number(clip.endsWith("Surface_Strafe_FR_Slow")) - this.sweep) * blend;
      this.pull += (Number(clip.endsWith("Under_Strafe_F_Slow")) - this.pull) * blend;
    }
    const speed = sample.swimFloor ? 0 : T.MathUtils.clamp(v / 2.2, -1, 1);
    this.rise += (speed - this.rise) * blend;
    this.bottom += (Number(!!sample.swimFloor) - this.bottom) * blend;
    return speed;
  }
}
