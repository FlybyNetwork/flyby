import climbs from "virtual:climbs";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import { FLAGS } from "../net/protocol.ts";
import type { Pose } from "../net/view.ts";

const SHAPES = 12;
/** Each climb kind's time (rules movement.rs TRAVERSALS), seconds. */
const CLIMB_S = [0.3, 0.67, 0.67, 0.67, 0.67, 1.67];

/** A climbing body's shapes where the bought clips draw it: the rules pose theirs by other moves, up to 0.7 m off. None on
 *  a page without those clips. */
function drawnClimb(p: Pose, yaw: number): number[][] | null {
  const poses = p.climb && climbs[p.climb.kind];
  if (!p.climb || !poses?.length) return null;
  const f = Math.min(1, Math.max(0, p.climb.t / CLIMB_S[p.climb.kind])) * (poses.length - 1),
    j = Math.min(Math.floor(f), poses.length - 2),
    [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
  return poses[j].map((from, i) => {
    const s = from.map((v, k) => v + (poses[j + 1][i][k] - v) * (f - j)),
      place = ([right, up, ahead]: number[]) => [
        p.pos[0] + right * cos - ahead * sin,
        p.pos[1] + up,
        p.pos[2] - right * sin - ahead * cos,
      ];
    return [...place(s.slice(0, 3)), ...place(s.slice(3, 6)), s[6]];
  });
}

/** How far along the unit `u` from `p` a round shape is met, or Infinity. */
function roundMet(p: readonly number[], u: readonly number[], [ax, ay, az, bx, by, bz, r]: number[]): number {
  const w = [p[0] - ax, p[1] - ay, p[2] - az],
    v = [bx - ax, by - ay, bz - az],
    dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const vv = dot(v, v),
    vu = dot(v, u),
    vw = dot(v, w),
    a = vv - vu * vu,
    b = vv * dot(u, w) - vw * vu,
    c = vv * dot(w, w) - vw * vw - r * r * vv;
  /** Where the ball around `m` is entered. */
  const ball = (m: number[]) => {
    const o = [p[0] - m[0], p[1] - m[1], p[2] - m[2]],
      along = dot(o, u),
      h = along * along - dot(o, o) + r * r;
    return h < 0 || Math.sqrt(h) < along ? Infinity : Math.max(0, -along - Math.sqrt(h));
  };
  const ends = Math.min(ball([ax, ay, az]), ball([bx, by, bz])),
    h = b * b - a * c;
  if (a < 1e-9 || h < 0) return ends;
  const t = (-b - Math.sqrt(h)) / a,
    along = vw + t * vu;
  return t >= 0 && along > 0 && along < vv ? Math.min(t, ends) : ends;
}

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
      const drawn = drawnClimb(pose, yaw);
      return Array.from({ length: SHAPES }, (_, k) => {
        const row = Array.from(io().subarray(k * 8, k * 8 + 8));
        return drawn ? [...drawn[k], row[7]] : row;
      });
    },
    /** How far a round from `p` along unit `u` runs before it strikes it, Infinity past `max`. */
    meets(p: readonly number[], u: readonly number[], max: number) {
      if (!pose) return Infinity;
      const drawn = drawnClimb(pose, yaw);
      if (drawn) {
        const at = Math.min(...drawn.map((shape) => roundMet(p, u, shape)));
        return at <= max ? at : Infinity;
      }
      io().set(gait);
      return sim.hf_body_met(...args(pose), p[0], p[1], p[2], u[0], u[1], u[2], max, 1, ...hips(pose));
    },
  };
}
