// What the match server says about a fight, as the local player sees it: the hit marker on its Hit, the edge of the
// screen toward where a Damaged came from, and the wait between its Kill and its coming back. Data only; the page draws it.
import type { MatchEvent, NetClient } from "./client.ts";
import { wrapAngle } from "./view.ts";
import { NO_WEAPON, TICK_RATE, yawOf, type Score } from "./protocol.ts";
import { WEAPONS } from "../sim/weapons.ts";
import { shownName } from "./scoreboard.ts";

/** Ticks of breath: a player's own state counts the ticks used. */
export const BREATH = 1280;
/** The hit marker's life. */
export const MARK_S = 0.18;
/** How long the edge toward a shot fades over. */
export const HURT_S = 1.2;
/** Hurt edges shown at once: a fourth shot takes the oldest's place. */
export const HURTS = 3;
/** How long a line of the kill feed is shown, and the lines kept. */
export const FEED_S = 6;
export const FEED_LINES = 5;
/** A gap between reads longer than this (ms; a hidden tab) makes the hits and shots heard across it old news: not shown. */
export const STALE_MS = 1000;

/** The screen turn, clockwise from straight up, of the edge toward a shot that came from wire yaw `from` (radians, the
 *  game's facing: a yaw a quarter turn more is to the left) while the view faces `viewYaw`. */
export const hurtTurn = (from: number, viewYaw: number) => -wrapAngle(from - viewYaw);

/** The dead screen's words: how, by whom (empty for a killer who has no score), and whether that name is a label the
 *  scoreboard made and not one the player typed. */
export const killedBy = (f: Pick<FightView, "killer" | "killerName" | "killerMade">): [string, string, boolean] =>
  f.killer === undefined
    ? ["Waiting", "", false]
    : f.killerName
      ? ["Killed by", f.killerName, f.killerMade]
      : ["Killed", "", false];

/** The words for a kill's gun: its name, and a head shot. */
export const feedGun = (l: Pick<FeedLine, "weapon" | "head">) =>
  `${WEAPONS[l.weapon]?.name ?? ""}${l.head ? " · head" : ""}`.trim();

/** A name in the feed (`made`: a label, not a name; see shownName). */
export interface FeedName {
  text: string;
  made: boolean;
}
/** One kill as the feed shows it, the names as the scoreboard had them when it was heard. `mine` is the local player's
 *  part in it; `at` when it was heard (ms) and `tick` the server tick of the death. */
export interface FeedLine {
  n: number;
  killer: FeedName;
  victim: FeedName;
  weapon: number;
  head: boolean;
  mine: "killer" | "victim" | null;
  at: number;
  tick: number;
}

/** Whether a line heard at or after `heldFrom` (ms) still waits for a death cam's replay, which has reached the server
 *  tick `reached`: by when the death was, not when it was read, which a late read or a burst after a stall would skew. */
export const feedHeld = (l: Pick<FeedLine, "at" | "tick">, heldFrom: number, reached: number) =>
  l.at >= heldFrom && l.tick > reached;

/** The kill feed's name for `s`, or for a player the scoreboard holds no score for. */
const named = (s: Score | null): FeedName => (s ? shownName(s) : { text: "player", made: true });

export class FightView {
  /** The newest kills heard, oldest first, FEED_LINES at most; `at` is when each was heard (ms, the reader's clock). */
  readonly feed: FeedLine[] = [];
  /** Lines the feed keeps, FEED_LINES unless the settings page sets fewer or more. */
  private feedMax = FEED_LINES;
  get feedLines() {
    return this.feedMax;
  }
  set feedLines(n: number) {
    this.feedMax = n;
    this.feed.splice(0, Math.max(0, this.feed.length - n));
  }
  private fed = 0;
  /** The marker's kind and seconds left; `marks` counts Hits heard, so a reader sees a new one. */
  mark: "hit" | "kill" | null = null;
  /** A Hit marked in the marker's frame was to the head. */
  markHead = false;
  markLife = 0;
  marks = 0;
  /** Each edge's way to the shot as a wire yaw (radians) and its seconds left. */
  readonly hurts = Array.from({ length: HURTS }, () => ({ from: 0, life: 0 }));
  /** Ticks of breath the living player has used, as its own state had it last. */
  breathUsed = 0;
  /** Ticks left of the player's own return shield, 0 with none. */
  shield = 0;
  /** The most ticks this shield was seen with, for the share left. */
  shieldFrom = 0;
  private shieldOf = -1;
  /** Placed again since the break came: the next match is on, though its first MatchState may be up to a second behind. */
  private begun = false;
  private shotsThen = 0;
  /** The player is dead: by its own state, or by a Kill heard that its state does not show yet. */
  dead = false;
  /** Dead as last read, kept when the link ends: a player whose link is lost while dead is still down on the picture
   *  left held, with no gun, crosshair or ammo drawn on it. */
  down = false;
  /** The killer's seat once a Kill is heard; undefined while alive, and while dead with no Kill heard (a join in the
   *  break between matches, a rejoin while waiting). */
  killer: number | null | undefined = undefined;
  /** The killer's name as the scoreboard had it when the Kill was heard: a seat changes hands and a leaver loses theirs.
   *  Empty for a seat the scoreboard held no score for. */
  killerName = "";
  /** That killer's lasting id (`Score.who`), null with no score: the board marks their row by it, as a seat changes hands. */
  killerWho: number | null = null;
  /** That name is the scoreboard's label for a player with none, drawn apart from a typed name that reads the same. */
  killerMade = false;
  /** The player's own name as the Kill gave it, for the replay's label, named as the feed names it. */
  victimName = "";
  /** That name is the scoreboard's label, or the feed's 'player' with no score, drawn as killerMade is. */
  victimMade = false;
  private backHeard = false;
  private seenDead = false;
  /** When the death was, as the Kill tells it (ms, the reader's clock): the moment heard, less how far the server's
   *  newest snapshot was past the death's tick then, so a Kill held up on a lossy link or a hidden tab does not restart the wait. */
  killedAt = 0;
  /** That Kill's gun and head shot, read even when it came too late for the feed; NO_WEAPON before the first. */
  killWeapon = NO_WEAPON;
  killHead = false;
  /** That Kill's fatal round: the tick it was fired and the killer's shot count with it (16 bits). */
  killFired = 0;
  killShot = 0;
  /** The killer's magazine after that round, and the ticks from the death to the Back (the match's wait). */
  killAmmo = 0;
  killBack = 0;
  /** The server tick the player's death was stepped on, as the Kill names it. */
  killTick = NaN;
  /** Seconds until the next match while the last is over (nobody comes back before it); null while one is played. */
  nextMatch: number | null = null;
  /** The death tick of the newest Kill heard, anyone's. */
  private newestKill = NaN;
  private readAt = NaN;
  private heardTick = NaN;
  /** The client's tick at the last read. */
  private readTick = 0;
  /** Every Kill's victim by lasting id, and the tick they are due back: the scoreboard does not tell the dead apart from
   *  the living. */
  private fallen = new Map<number, number>();
  private matchNo: number | undefined;
  /** The ids of those killed and not yet due back, as of the last read. */
  downs(): number[] {
    return [...this.fallen].filter(([, due]) => due > this.readTick).map(([who]) => who);
  }

  /** Takes every match event the client holds (it is their one reader), at `now` ms. */
  read(
    client: Pick<NetClient, "matchEvents" | "seat" | "matchState" | "tick" | "serverTick">,
    now: number,
    dead = false,
  ) {
    const evs = client.matchEvents,
      stale = now - this.readAt > STALE_MS;
    this.readAt = now;
    this.readTick = client.tick;
    this.heardTick = client.serverTick;
    for (let i = 0; i < evs.length; i++)
      if (!stale || evs[i].kind === "kill" || evs[i].kind === "back") this.take(evs[i], client.seat, now, stale);
    evs.length = 0;
    const m = client.matchState;
    const was = this.nextMatch;
    this.nextMatch = m?.over ? Math.ceil(m.ticksLeft / TICK_RATE) : null;
    // A new match: the last one's Kill no longer says the player is out, though its Back may come after.
    // A break the reads skipped (a hidden tab, the replay holding the camera) is a new match number all the same.
    const no = m?.matchNumber,
      next = no !== undefined && this.matchNo !== undefined && no !== this.matchNo;
    if (no !== undefined) this.matchNo = no;
    if ((was !== null && this.nextMatch === null) || next) {
      this.killBack = 0;
      this.fallen.clear();
      this.begun = false;
    }
    // The Kill and the Back come beside the state that shows them, not in step with it: the killer's name is kept until
    // the state is alive again and either was dead since the Kill or the Back was heard.
    if (dead) this.seenDead = true;
    else if (this.killer !== undefined && (this.backHeard || this.seenDead)) {
      this.killer = undefined;
      this.killHead = false;
      this.killTick = NaN;
    }
    if (!dead && this.killer === undefined) this.seenDead = this.backHeard = false;
    this.down = this.dead = dead || this.killer !== undefined;
  }

  /** The match is over and the player's death was its last kill. */
  get finalKill() {
    return this.nextMatch !== null && typeof this.killer === "number" && this.killTick === this.newestKill;
  }

  /** The link closed: nothing more will be heard, so no wait is shown. */
  end() {
    this.fallen.clear();
    this.matchNo = undefined;
    this.breathUsed = 0;
    this.feed.length = 0;
    this.killer = undefined;
    this.killTick = NaN;
    this.dead = this.seenDead = this.backHeard = false;
    this.nextMatch = null;
    for (const h of this.hurts) h.life = 0;
  }

  /** `old`: heard across a gap, so not news for the feed. */
  take(m: MatchEvent, seat: number, now: number, old = false) {
    switch (m.kind) {
      // A kill read in the same frame as a later plain hit keeps its red marker.
      case "hit":
        this.markHead = m.zone === "head" || (this.markHead && this.markLife === MARK_S);
        this.mark = m.killed || (this.mark === "kill" && this.markLife === MARK_S) ? "kill" : "hit";
        this.markLife = MARK_S;
        this.marks++;
        return;
      case "damaged": {
        let slot = this.hurts[0];
        for (const h of this.hurts) if (h.life < slot.life) slot = h;
        slot.from = yawOf(m.from);
        slot.life = HURT_S;
        return;
      }
      case "kill": {
        const by = m.by;
        if (!old) {
          this.feed.push({
            n: this.fed++,
            killer: named(by),
            victim: named(m.of),
            weapon: m.weapon,
            head: m.head,
            mine: m.killer === seat ? "killer" : m.victim === seat ? "victim" : null,
            at: now,
            tick: m.tick,
          });
          if (this.feed.length > this.feedMax) this.feed.shift();
        }
        if (!(m.tick < this.newestKill)) this.newestKill = m.tick;
        if (m.of) this.fallen.set(m.of.who, m.tick + m.back);
        if (m.victim !== seat) return;
        const name = by ? shownName(by) : { text: "", made: false };
        this.killer = m.killer;
        this.killerWho = by?.who ?? null;
        this.killerName = name.text;
        this.killerMade = name.made;
        ({ text: this.victimName, made: this.victimMade } = named(m.of));
        const late = this.heardTick - m.tick;
        this.killedAt = now - (late > 0 ? (late * 1000) / TICK_RATE : 0);
        this.backHeard = this.seenDead = false;
        this.killWeapon = m.weapon;
        this.killHead = m.head;
        this.killFired = m.fired;
        this.killShot = m.shot;
        this.killAmmo = m.ammo;
        this.killBack = m.back;
        this.killTick = m.tick;
        return;
      }
      case "back":
        if (m.seat === seat) {
          this.breathUsed = 0;
          this.begun = this.nextMatch !== null;
          if (this.killer !== undefined) this.backHeard = true;
        }
        return;
    }
  }

  /** `own` is the player's own state, null with none. `own.shield`: the placing it is of, the ticks it has left if not
   *  fired away, and the pulls fired in all lives. */
  step(
    dt: number,
    own: { used: number; dead: boolean; shield?: { placed: number; left: number; shots: number } } | null = null,
  ) {
    // Ended by a pull since the placing. The count is predicted: one the server refuses is taken back, and the shield shows again.
    const s = own?.shield;
    if (s) {
      if (s.placed !== this.shieldOf) {
        this.shieldOf = s.placed;
        this.shotsThen = s.shots;
      }
      this.shotsThen = Math.min(this.shotsThen, s.shots);
    }
    this.shield =
      own && s && !own.dead && (this.nextMatch === null || this.begun) && s.shots === this.shotsThen
        ? Math.max(0, s.left)
        : 0;
    this.shieldFrom = own && s && !own.dead && s.left > 0 ? Math.max(this.shieldFrom, s.left) : 0;
    if (own && !own.dead) this.breathUsed = own.used;
    if (this.markLife > 0 && (this.markLife -= dt) <= 0) {
      this.markLife = 0;
      this.mark = null;
    }
    for (const h of this.hurts) if (h.life > 0) h.life = Math.max(0, h.life - dt);
  }

  /** Seconds left of the wait's whole seconds at `now` ms, each a full second (3 s and 3.5 s both count 3, 2, 1); 0 in any part second over. */
  waitLeft(now: number) {
    return Math.max(0, Math.ceil(Math.floor(this.killBack / TICK_RATE) - (now - this.killedAt) / 1000));
  }
}
