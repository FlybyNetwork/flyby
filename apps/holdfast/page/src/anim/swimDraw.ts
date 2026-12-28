import type { Object3D } from "three/webgpu";
/** How far through the draw after a swim, 0 to 1. */
export type Transfer = { progress: number };

// A released sight can keep an arbitrarily small residual for a full life.
export const shoreAiming = (ads: number) => ads > 0.01;
export const shoreHidden = (draw?: Transfer) => !!draw && draw.progress < 0.45;

// A final interpolated exchange sample may coincide with the first wet
// tick. Never update the magazine or its hand after the weapon is hidden.
export function waterInput<T extends { swim?: string; reload: number }>(frame: T): T {
  return frame.swim && frame.reload >= 0 ? { ...frame, reload: -1 } : frame;
}

// The water signal owns the entire stroke, including a stationary tread.
// Only restore visibility borrowed from this exact holder. A view reset
// or a new equipment action takes priority over the shore animation.
export class SwimDraw {
  private hidden?: Object3D;
  private elapsed = Infinity;
  private readonly draw: Transfer = { progress: 0 };

  reset() {
    if (this.hidden) this.hidden.visible = true;
    this.hidden = undefined;
    this.elapsed = Infinity;
  }

  step(dt: number, holder: Object3D | undefined, swimming: boolean, busy: boolean) {
    if (this.hidden && this.hidden !== holder) this.reset();
    if (swimming) {
      if (holder?.visible) {
        this.hidden = holder;
        holder.visible = false;
      }
      this.elapsed = 0;
      return;
    }
    if (busy) {
      this.reset();
      return;
    }
    if (this.elapsed >= 0.36) return;
    this.elapsed += Math.max(0, dt);
    this.draw.progress = Math.min(1, this.elapsed / 0.36);
    if (this.hidden && !shoreHidden(this.draw)) {
      this.hidden.visible = true;
      this.hidden = undefined;
    }
    return this.draw;
  }
}

// The stroke ends with both arms extended. Ease the initial wrist
// reversal without slowing the equip clip or delaying the ready pose.
export function shoreArmTime(dt: number, draw?: Transfer) {
  if (!draw) return dt;
  const t = Math.min(1, draw.progress / 0.52);
  return dt * (0.54 + 0.46 * t * t * (3 - 2 * t));
}
