// Other players as the snapshots report them, kept per seat and join generation for drawing in the past: plain data,
// nothing drawn here.
import {
  FLAGS,
  hipsOf,
  pitchOf,
  SNAPSHOT_EVERY,
  SWIM_PITCH_MAX,
  TICK_RATE,
  yawOf,
  type Hips,
  type Other,
} from "./protocol.ts";
import { DELAY_TICKS, GAP_TICKS } from "./view.ts";

/** Snapshot records kept per player: enough to draw DELAY_TICKS + GAP_TICKS (view.ts) behind the newest, plus one gap,
 *  so a 250 ms stall or hitch is still interpolated: 12 records of about 100 bytes, about 1.2 kB a player. */
export const KEPT = (DELAY_TICKS + GAP_TICKS) / SNAPSHOT_EVERY + 2;
/** Snapshot records kept per player for the death cam's replay (deathcam.ts): 4 s, 128 records, about 13 kB a player. */
export const HISTORY = (4 * TICK_RATE) / SNAPSHOT_EVERY;
/** Players who left kept for a death cam. */
const LEFT_KEPT = 16;
/** Newer snapshots in a row without a seat after which it is retired as left: about a second. */
export const ABSENT_SNAPSHOTS = 34;

/** A reload its records show: the last tick before it, or with `late`, under way in the first record held, the tick before that. */
interface Reloading {
  since: number;
  late: boolean;
}
export const reloadingIn = (r: OtherRecord, last?: OtherRecord): Reloading | undefined =>
  !(r.flags & FLAGS.reloading) ? undefined : (last?.reload ?? { since: last?.tick ?? r.tick - 1, late: !last });

export interface OtherRecord {
  tick: number;
  pos: [number, number, number];
  yaw: number;
  pitch: number;
  stance: number;
  knocked?: boolean;
  flags: number;
  weapon: number;
  fit?: number;
  health: number;
  /** The player's trigger pulls seen up to this record (OtherPlayer.shots as it was taken). */
  shots: number;
  /** A climb or vault under way: its kind (TRAVERSAL_CLIPS), seconds into it and the way the body faces. */
  climb: Climb | null;
  /** The body's lean (-1 left to 1 right) and eye height above the feet (m), as hits on it are judged. */
  lean: number;
  eye: number;
  /** The swim posture (0 treading to 1 flat) and the flat body's pitch (rad, up positive), as hits on it are judged. */
  swim: number;
  swimPitch: number;
  /** Its hips and turn step, square to the view when the record had none. */
  hips?: Hips;
  /** The carrier's slots, the plates' health in it, the ticks a plate's hold has run and the use (protocol.ts Other). */
  carrier: number;
  armor: number;
  insert: number;
  using: number;
  /** The plate log. */
  plate: number;
  /** The yaw and pitch its newest pull's first shot left along, when not the view's (Other.miss). */
  shot?: [number, number];
  /** The reload it is in, set as it is kept: known however far on, the records before it gone. */
  reload?: Reloading;
}
/** A snapshot's record of `o` for `tick`, unpacked; its `shots` are set by the reader. */
export const recordOf = (o: Other, tick: number): OtherRecord => ({
  tick,
  pos: [o.pos[0], o.pos[1], o.pos[2]],
  yaw: yawOf(o.yaw),
  pitch: pitchOf(o.pitch),
  stance: o.stance,
  knocked: o.knocked,
  flags: o.flags | (o.working ? FLAGS.working : 0) | (o.ladder ? FLAGS.ladder : 0) | (o.empty ? FLAGS.empty : 0),
  weapon: o.weapon,
  fit: o.fit ?? 0,
  health: o.health,
  shots: 0,
  climb: o.climb
    ? {
        kind: o.climb - 1,
        t: o.climbT! / 128,
        heading: yawOf(o.climbHeading!),
        begin: tick - o.climbFrom!,
        end: tick + o.climbLeft!,
      }
    : null,
  lean: (o.lean ?? 0) / 127,
  eye: o.eye / 128,
  swim: (o.swim ?? 0) / 255,
  swimPitch: ((o.swimPitch ?? 0) / 127) * SWIM_PITCH_MAX,
  hips: o.hips === undefined ? { facing: yawOf(o.yaw), step: 0, ticks: 0 } : hipsOf(o.hips),
  carrier: o.carrier ?? 1,
  armor: o.armor ?? 0,
  insert: o.insert ?? 0,
  using: o.using ?? 0,
  plate: o.plate ?? 0,
  ...(o.miss ? { shot: [yawOf((o.yaw + o.miss[0]) & 0xffff), pitchOf(o.pitch + o.miss[1])] as [number, number] } : {}),
});
/** `begin`: the first tick with the climb; `end`: the first tick without it, the owner's landing. */
export interface Climb {
  kind: number;
  t: number;
  heading: number;
  begin: number;
  end: number;
}
const PLACED_KEPT = 4;
export interface OtherPlayer {
  seat: number;
  generation: number;
  records: OtherRecord[];
  /** The same records over the last HISTORY, newest last: the newest of `records` is always the newest here. */
  history: OtherRecord[];
  /** Trigger pulls seen since this client first held a record of the player (the first record is the baseline). */
  shots: number;
  /** The running total (u16) of the newest record held. */
  total: number;
  left: boolean;
  /** The ticks of the server's Backs for this player (each the first tick played from a new place), newest last: the
   *  body is not drawn travelling there (view.ts poseAt). */
  placed?: number[];
}

export class Others {
  /** Seated players by seat, newest records last. */
  readonly seats = new Map<number, OtherPlayer>();
  /** Players who left since `takeLeft` was last called. */
  private gone: OtherPlayer[] = [];
  /** Recently replaced or left players, oldest first. */
  private past: readonly OtherPlayer[] = [];
  private readonly absent = new Map<number, number>();
  /** One snapshot's records for `tick`. */
  apply(tick: number, others: Other[]): void {
    const present = new Set<number>();
    for (const o of others) {
      present.add(o.seat);
      const rec = recordOf(o, tick);
      const p = this.seats.get(o.seat);
      if (p?.generation === o.generation) {
        this.take(p, rec, o.shots);
        continue;
      }
      if (p) this.retire(p);
      rec.reload = reloadingIn(rec);
      this.seats.set(o.seat, {
        seat: o.seat,
        generation: o.generation,
        records: [rec],
        history: [rec],
        shots: 0,
        total: o.shots,
        left: false,
      });
    }
    for (const [seat, p] of this.seats) {
      const n = present.has(seat) ? 0 : (this.absent.get(seat) ?? 0) + 1;
      if (n < ABSENT_SNAPSHOTS) this.absent.set(seat, n);
      else this.retire(p);
    }
  }

  /** Takes `r`; the shots are the running total's difference. */
  private take(p: OtherPlayer, r: OtherRecord, total: number): void {
    const last = p.records[p.records.length - 1];
    p.shots += (total - p.total) & 0xffff;
    p.total = total;
    r.shots = p.shots;
    r.reload = reloadingIn(r, last);
    p.records.push(r);
    if (p.records.length > KEPT) p.records.shift();
    p.history.push(r);
    if (p.history.length > HISTORY) p.history.shift();
  }

  private retire(p: OtherPlayer) {
    p.left = true;
    this.seats.delete(p.seat);
    this.absent.delete(p.seat);
    this.gone.push(p);
    this.past = [...this.past, p].slice(-LEFT_KEPT);
  }

  /** The server's Back for `seat`: its player plays from a new place from `tick` on. */
  placedAt(seat: number, tick: number) {
    const p = this.seats.get(seat);
    if (!p) return;
    (p.placed ??= []).push(tick);
    if (p.placed.length > PLACED_KEPT) p.placed.shift();
  }
  /** The players who left among the last LEFT_KEPT gone, oldest first: a death cam replays them up to their leave. The
   *  same array until one more goes. */
  leftRecently(): readonly OtherPlayer[] {
    return this.past;
  }
  takeLeft(): OtherPlayer[] {
    const g = this.gone;
    this.gone = [];
    return g;
  }
}
