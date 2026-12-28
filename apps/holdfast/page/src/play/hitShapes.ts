import type { SimExports } from "../../rules/js/sim-wasm.ts";
import { FLAGS } from "../net/protocol.ts";
import type { Pose } from "../net/view.ts";

const SHAPES = 12;

export type JudgeSim = Pick<
  SimExports,
  "memory" | "hf_io" | "hf_show_aim" | "hf_show_yaw" | "hf_show_gait" | "hf_body_at" | "hf_body_met"
>;

type BodyArgs = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
/** A new body's gait as hf_show_gait keeps it (rules gait.rs pack): no stride (STILL), blending from none. */
const stillGait = () => Float64Array.of(40, 0, 0, 40, 0, 40, 0, 40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);

/** Another player's body as the match server judges it (hitbox::body), from the pose it is drawn with: its arms raised by
 *  the aim flag eased each frame as the drawn arms are (hf_show_aim) facing as its hips do (hf_show_yaw), carried by
 *  the stride it is drawn in (hf_show_gait) and, standing still, moved with its hips. */
export function judgedBody(sim: JudgeSim) {
  let pose: Pose | null = null,
    aim = 0,
    yaw = 0,
    gait = stillGait();
  const io = () => new Float64Array(sim.memory.buffer, sim.hf_io(), 8 * SHAPES);
  const args = (p: Pose) =>
    [
      ...p.pos,
      p.eye,
      p.lean,
      yaw,
      p.weapon,
      aim,
      p.pitch,
      p.swim,
      p.swimPitch,
      p.climb ? p.climb.kind + 1 : 0,
      p.climb?.t ?? 0,
    ] as unknown as BodyArgs;
  const hips = (p: Pose) => (p.hips ? [p.hips.facing, p.hips.step * (p.hips.ticks + 1)] : [NaN, 0]) as [number, number];
  return {
    /** A new occupant, or a life after a death, starts lowered, as the server's rewound aim does. */
    reset() {
      pose = null;
      aim = 0;
      gait = stillGait();
    },
    step(dt: number, p: Pose) {
      if (!pose) yaw = p.yaw;
      aim = sim.hf_show_aim(aim, p.flags & FLAGS.ads ? 1 : 0, 0, dt);
      yaw = p.climb
        ? p.climb.heading
        : p.hips
          ? sim.hf_show_yaw(p.hips.facing, p.yaw, p.stance, p.eye, Infinity, 1, 0, 0, 1, 0)
          : p.yaw;
      io().set(gait);
      sim.hf_show_gait(
        p.pos[0],
        p.pos[1],
        p.pos[2],
        p.vel[0],
        p.vel[2],
        p.stance,
        p.flags & FLAGS.grounded && !p.climb && !(p.flags & FLAGS.ladder) ? 1 : 0,
        p.flags & FLAGS.sprinting ? 1 : 0,
        p.flags & FLAGS.pushing ? 1 : 0,
        p.yaw,
        dt,
      );
      gait = io().slice(0, gait.length);
      pose = p;
    },
    /** Its shapes, head first: end a, end b, radius and zone each; none before its first pose. */
    rows(): number[][] {
      if (!pose) return [];
      io().set(gait);
      if (sim.hf_body_at(...args(pose), 1, ...hips(pose)) !== SHAPES) return [];
      return Array.from({ length: SHAPES }, (_, k) => Array.from(io().subarray(k * 8, k * 8 + 8)));
    },
    /** How far a round from `p` along unit `u` runs before it strikes it, Infinity past `max`. */
    meets(p: readonly number[], u: readonly number[], max: number) {
      if (!pose) return Infinity;
      io().set(gait);
      return sim.hf_body_met(...args(pose), p[0], p[1], p[2], u[0], u[1], u[2], max, 1, ...hips(pose));
    },
  };
}
