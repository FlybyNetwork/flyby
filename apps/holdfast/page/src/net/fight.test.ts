import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { BREATH, FEED_LINES, FightView, HURT_S, HURTS, MARK_S, STALE_MS, killedBy } from "./fight.ts";
import { DEAD_EYE, fallenView, fallFrom, type OwnFall } from "./deathcam.ts";
import type { MatchEvent, NetClient } from "./client.ts";
import { NO_WEAPON, TICK_RATE, type Score } from "./protocol.ts";
import { Scoreboard } from "./scoreboard.ts";

const SEAT = 2;
const hit = (killed: boolean) => ({ kind: "hit", killed }) as unknown as MatchEvent;
const damaged = (from: number) => ({ kind: "damaged", from }) as unknown as MatchEvent;
const kill = (victim: number, killer: number, weapon = NO_WEAPON, head = false) =>
  ({ kind: "kill", victim, killer, weapon, head, back: 3 * TICK_RATE }) as unknown as MatchEvent;
const back = (seat: number) => ({ kind: "back", seat }) as unknown as MatchEvent;
const client = (
  evs: MatchEvent[],
  state: { over: boolean; ticksLeft: number } | null = null,
  scoreboard = new Scoreboard(),
) =>
  // As the client keeps them: a kill with the scores its seats had as it arrived.
  ({
    matchEvents:
      (evs.forEach(
        (e) => e.kind === "kill" && Object.assign(e, { by: scoreboard.at(e.killer), of: scoreboard.at(e.victim) }),
      ),
      evs),
    seat: SEAT,
    matchState: state && { kind: "matchState", scores: [], ...state },
    tick: 0,
    serverTick: 0,
    scoreboard,
  }) as unknown as Pick<NetClient, "matchEvents" | "seat" | "matchState" | "tick" | "serverTick" | "scoreboard">;
const hurtsUp = (f: FightView) => f.hurts.filter((h) => h.life > 0).length;
const board = (scores: Score[]) => {
  const b = new Scoreboard();
  b.take({ kind: "matchState", scores, over: false, ticksLeft: 100 } as never);
  return b;
};

describe("the fight as the local player sees it", () => {
  it("reads every event once and empties the list", () => {
    const f = new FightView(),
      evs = [hit(false), damaged(100)];
    f.read(client(evs), 0);
    expect([f.marks, hurtsUp(f), evs.length]).toEqual([1, 1, 0]);
    expect([f.mark, f.markLife]).toEqual(["hit", MARK_S]);
  });

  it("a kill keeps its marker when a plain hit is read after it in the same frame, and loses it to a later frame's hit", () => {
    const f = new FightView();
    f.read(client([hit(true), hit(false)]), 0);
    expect([f.mark, f.marks]).toEqual(["kill", 2]);
    f.step(0.016);
    f.read(client([hit(false)]), 16);
    expect(f.mark).toBe("hit");
  });

  it("a frame's Hits confirm the best of them: a head if any was to the head, whichever came last; a later frame's its own", () => {
    const f = new FightView(),
      struck = (killed: boolean, zone: string) => ({ kind: "hit", killed, zone }) as unknown as MatchEvent;
    f.read(client([struck(true, "head"), struck(false, "chest")]), 0);
    expect([f.mark, f.markHead]).toEqual(["kill", true]);
    f.step(0.016);
    f.read(client([struck(false, "chest")]), 16);
    expect([f.mark, f.markHead]).toEqual(["hit", false]);
  });

  it("the marker and the edges run out", () => {
    const f = new FightView();
    f.read(client([hit(true), damaged(0)]), 0);
    f.step(MARK_S + 0.01);
    expect([f.mark, f.markLife]).toEqual([null, 0]);
    expect(f.hurts.filter((h) => h.life > 0)).toHaveLength(1);
    f.step(HURT_S);
    expect(f.hurts.every((h) => h.life === 0)).toBe(true);
  });

  it("the return shield counts down to nothing, and a pull ends it for that life, unless the server takes the pull back", () => {
    const f = new FightView();
    const at = (left: number, shots: number, placed = 100, dead = false) => {
      f.step(1 / 64, { used: 0, dead, shield: { placed, left, shots } });
      return f.shield;
    };
    f.read(client([]), 0);
    expect([at(191, 7), at(1, 7), at(0, 7), at(-40, 7)], "runs out").toEqual([191, 1, 0, 0]);
    expect([at(191, 7, 500), at(150, 8, 500), at(149, 8, 500)], "ended by a pull").toEqual([191, 0, 0]);
    expect(at(240, 8, 500), "and not brought back by a longer end").toBe(0);
    expect(at(140, 7, 500), "the pull refused").toBe(140);
    // A pull predicted past the placing and then taken back: the next one still ends it.
    expect([at(191, 9, 900), at(190, 8, 900), at(189, 9, 900)]).toEqual([191, 190, 0]);
    expect(at(191, 9, 1300, true), "dead").toBe(0);
    f.read(client([], { over: true, ticksLeft: 100 }), 16);
    expect(at(150, 9, 1300), "nobody is hurt between rounds").toBe(0);
    f.step(1 / 64);
    expect(f.shield, "no state").toBe(0);
  });

  it("placed again in the next match the return shield shows at once, before the first MatchState to say the break is over; in the break it does not", () => {
    const f = new FightView(),
      over = { over: true, ticksLeft: 5 },
      back = { kind: "back", seat: SEAT } as unknown as MatchEvent;
    const at = (placed: number, left: number) => {
      f.step(1 / 64, { used: 0, dead: false, shield: { placed, left, shots: 0 } });
      return f.shield;
    };
    // A comeback heard with the news of the end is of the match that ended.
    f.read(client([back], over), 0);
    expect(at(100, 150)).toBe(0);
    f.read(client([{ ...back, seat: 3 } as MatchEvent], over), 16);
    expect(at(100, 149), "another's").toBe(0);
    f.read(client([back], over), 32);
    expect(at(700, 192)).toBe(192);
    f.read(client([], over), 48);
    expect(at(700, 191), "still no MatchState").toBe(191);
    f.read(client([], { over: false, ticksLeft: 9000 }), 64);
    expect(at(700, 150)).toBe(150);
    f.read(client([], over), 80);
    expect(at(700, 149), "the next break").toBe(0);
  });

  it("breath is the living player's own count, as last read while dead, and whole again once back or ended", () => {
    const rules = readFileSync(new URL("../../rules/src/player.rs", import.meta.url), "utf8");
    expect(Number(rules.match(/pub const BREATH: f64 = ([\d.]+);/)![1])).toBe(BREATH);
    const f = new FightView(),
      own = (used: number, dead = false) => ({ used, dead });
    f.step(0.1, own(0));
    expect(f.breathUsed).toBe(0);
    f.step(0.1, own(BREATH / 4));
    expect(f.breathUsed).toBe(BREATH / 4);
    f.step(0.1, own(0, true));
    expect(f.breathUsed).toBe(BREATH / 4);
    f.read(client([back(SEAT)]), 700);
    expect(f.breathUsed).toBe(0);
    f.step(0.1, own(40));
    f.end();
    expect(f.breathUsed).toBe(0);
  });

  it("one more shot than there are edges takes the oldest edge's place", () => {
    const f = new FightView();
    for (let i = 0; i < HURTS; i++) {
      f.read(client([damaged(i * 1000)]), i * 100);
      f.step(0.1);
    }
    const oldest = f.hurts.reduce((a, h) => (h.life < a.life ? h : a));
    f.read(client([damaged(60000)]), HURTS * 100);
    expect(oldest.life).toBe(HURT_S);
    expect(hurtsUp(f)).toBe(HURTS);
  });

  it("a head shot death is forgotten once alive again: the next death, its Kill not yet heard, falls as no head shot", () => {
    const f = new FightView();
    f.read(client([kill(SEAT, 5, 0, true)]), 0, true);
    expect(f.killHead).toBe(true);
    f.read(client([back(SEAT)]), 100, true);
    f.read(client([]), 200, false);
    expect([f.killer, f.killHead]).toEqual([undefined, false]);
    f.read(client([]), 300, true);
    expect(f.killHead, "dead by its own state, no Kill yet").toBe(false);
  });

  it("only the player's own kill and coming back change the wait", () => {
    const f = new FightView();
    f.read(client([kill(SEAT + 1, SEAT), back(SEAT + 1)]), 0);
    expect(f.killer).toBeUndefined();
    f.read(client([kill(SEAT, 4)]), 1000);
    expect([f.killer, f.waitLeft(1000), f.waitLeft(1000 + 3000 + 1)], "the wait the Kill names").toEqual([4, 3, 0]);
    // The 3.5 s count 3, 2, 1, never 4; the last half second is the coming back.
    f.take({ ...kill(SEAT, 4), back: 3.5 * TICK_RATE } as MatchEvent, SEAT, 1000);
    expect([0, 600, 1010, 2010, 2990, 3010].map((t) => f.waitLeft(1000 + t))).toEqual([3, 3, 2, 1, 1, 0]);
    f.read(client([back(SEAT + 1)]), 1100);
    expect(f.killer).toBe(4);
    f.read(client([back(SEAT)]), 1200);
    expect(f.killer).toBeUndefined();
  });

  it("names the killer as the scoreboard did when the kill was heard", () => {
    const f = new FightView(),
      gull = {
        who: 7,
        seat: 5,
        kills: 1,
        deaths: 0,
        assists: 0,
        team: null,
        number: null,
        bot: false,
        ping: null,
        finish: null,
        inPlay: false,
        name: "Gull",
      };
    f.read(client([kill(SEAT, 5)], null, board([gull])), 0);
    expect([f.killerName, killedBy(f)]).toEqual(["Gull", ["Killed by", "Gull", false]]);
    // The killer leaves and another takes the seat while the wait runs: the name heard stays.
    f.read(
      client(
        [],
        null,
        board([
          { ...gull, seat: null },
          {
            bot: false,
            ping: null,
            finish: null,
            inPlay: false,
            team: null,
            number: null,
            who: 9,
            seat: 5,
            kills: 0,
            deaths: 0,
            assists: 0,
            name: "Pike",
          },
        ]),
      ),
      100,
      true,
    );
    expect(f.killerName).toBe("Gull");
    // A player with no name is the scoreboard's own label for them, by their number in the match and not their seat.
    f.read(client([kill(SEAT, 5)], null, board([{ ...gull, name: "" }])), 200);
    expect(killedBy(f)).toEqual(["Killed by", "player 7", true]);
    // A player who typed that same label is told apart from them: theirs is a name, not a label.
    f.read(client([kill(SEAT, 5)], null, board([{ ...gull, who: 3, name: "player 7" }])), 250);
    expect(killedBy(f)).toEqual(["Killed by", "player 7", false]);
    // A seat the scoreboard has no score for names nobody.
    f.read(client([kill(SEAT, 6)], null, board([gull])), 300);
    expect([f.killer, f.killerName, killedBy(f)]).toEqual([6, "", ["Killed", "", false]]);
    f.read(client([back(SEAT)]), 500);
    expect(killedBy(f)).toEqual(["Waiting", "", false]);
  });

  it("while a match is over the wait is the time to the next match, not the usual count", () => {
    const f = new FightView();
    f.read(client([kill(SEAT, 5)], { over: false, ticksLeft: 640 }), 0);
    expect(f.nextMatch).toBeNull();
    f.read(client([], { over: true, ticksLeft: 7 * TICK_RATE + 1 }), 100);
    expect(f.nextMatch).toBe(8);
    f.read(client([], { over: false, ticksLeft: 38400 }), 200);
    expect(f.nextMatch).toBeNull();
    f.read(client([], null), 300);
    expect(f.nextMatch).toBeNull();
  });

  it("after a gap between reads (a hidden tab), old hits and shots are not shown, a kill and a coming back still count", () => {
    const f = new FightView();
    f.read(client([hit(false)]), 0);
    expect(f.marks).toBe(1);
    f.read(client([hit(true), damaged(0), kill(SEAT, 4)]), STALE_MS + 1);
    expect([f.marks, hurtsUp(f), f.killer]).toEqual([1, 0, 4]);
    f.read(client([hit(true), back(SEAT)]), 2 * STALE_MS + 1);
    expect([f.marks, f.killer]).toEqual([2, undefined]);
  });

  it("dead by the player's own state with no Kill heard (a join in the break, a rejoin): shown as waiting, with no killer", () => {
    const f = new FightView();
    f.read(client([], { over: true, ticksLeft: 5 * TICK_RATE }), 0, true);
    expect([f.dead, f.killer, f.nextMatch]).toEqual([true, undefined, 5]);
    f.read(client([], { over: false, ticksLeft: 100 }), 100, false);
    expect([f.dead, f.killer]).toEqual([false, undefined]);
  });

  it("the killer's name is kept from the Kill until the state is alive again, whichever of the Back and the state comes first", () => {
    // The Kill before the state shows the death; the Back before the state shows the return.
    let f = new FightView();
    f.read(client([kill(SEAT, 4)]), 0, false);
    expect([f.dead, f.killer]).toEqual([true, 4]);
    f.read(client([]), 16, true);
    f.read(client([back(SEAT)]), 3000, true);
    expect([f.dead, f.killer]).toEqual([true, 4]);
    f.read(client([]), 3016, false);
    expect([f.dead, f.killer]).toEqual([false, undefined]);
    // The state alive again before the Back is heard; the late Back must not end the next death early.
    f = new FightView();
    f.read(client([kill(SEAT, 4)]), 0, true);
    f.read(client([]), 3000, false);
    expect([f.dead, f.killer]).toEqual([false, undefined]);
    f.read(client([back(SEAT)]), 3016, false);
    f.read(client([kill(SEAT, 6)]), 5000, false);
    expect([f.dead, f.killer]).toEqual([true, 6]);
    f.read(client([]), 5016, false);
    expect([f.dead, f.killer]).toEqual([true, 6]);
  });

  it("every kill heard is a line of the feed, named as the scoreboard had it then, with the local player's part in it", () => {
    const f = new FightView(),
      b = board([
        {
          bot: false,
          ping: null,
          finish: null,
          inPlay: false,
          team: null,
          number: null,
          who: 7,
          seat: 5,
          kills: 0,
          deaths: 0,
          assists: 0,
          name: "Gull",
        },
        {
          bot: false,
          ping: null,
          finish: null,
          inPlay: false,
          team: null,
          number: null,
          who: 8,
          seat: SEAT,
          kills: 0,
          deaths: 0,
          assists: 0,
          name: "Me",
        },
        {
          bot: false,
          ping: null,
          finish: null,
          inPlay: false,
          team: null,
          number: null,
          who: 9,
          seat: 4,
          kills: 0,
          deaths: 0,
          assists: 0,
          name: "",
        },
      ]);
    const shot = (victim: number, killer: number, weapon: number, head: boolean) =>
      ({ kind: "kill", victim, killer, weapon, head }) as unknown as MatchEvent;
    f.read(
      client([shot(4, 5, 0, true), shot(5, SEAT, 2, false), shot(SEAT, 4, 0, false), shot(6, 4, 0, false)], null, b),
      1000,
    );
    expect(f.feed.map((l) => [l.killer.text, l.victim.text, l.weapon, l.head, l.mine, l.at])).toEqual([
      ["Gull", "player 9", 0, true, null, 1000],
      ["Me", "Gull", 2, false, "killer", 1000],
      ["player 9", "Me", 0, false, "victim", 1000],
      // A seat with no score yet is nobody's name: a label, marked as made, as a nameless player's is.
      ["player 9", "player", 0, false, null, 1000],
    ]);
    expect([f.feed[0].victim.made, f.feed[3].victim.made, f.feed[0].killer.made]).toEqual([true, true, false]);
    // The names stay as heard when the seats change hands.
    f.read(
      client(
        [],
        null,
        board([
          {
            bot: false,
            ping: null,
            finish: null,
            inPlay: false,
            team: null,
            number: null,
            who: 1,
            seat: 5,
            kills: 0,
            deaths: 0,
            assists: 0,
            name: "Other",
          },
        ]),
      ),
      1100,
    );
    expect(f.feed[0].killer.text).toBe("Gull");
    // The oldest go first, and each line keeps its own number.
    f.read(client([shot(4, 5, 0, false), shot(4, 5, 0, false), shot(4, 5, 0, false)], null, b), 1200);
    expect([f.feed.length, f.feed.map((l) => l.n)]).toEqual([FEED_LINES, [2, 3, 4, 5, 6]]);
    // Kills heard across a gap (a hidden tab) are not news, though the player's own death still counts.
    f.read(client([shot(SEAT, 5, 0, false)], null, b), 1200 + STALE_MS + 1);
    expect([f.feed.map((l) => l.n), f.killerName]).toEqual([[2, 3, 4, 5, 6], "Gull"]);
    // The settings page's length: fewer drops the oldest at once, and later kills keep to it.
    f.feedLines = 2;
    expect(f.feed.map((l) => l.n)).toEqual([5, 6]);
    f.read(client([shot(4, 5, 0, false)], null, b), 1200 + STALE_MS + 2);
    expect(f.feed.map((l) => l.n)).toEqual([6, 7]);
    f.feedLines = 0;
    expect(f.feed.length).toBe(0);
    f.feedLines = FEED_LINES;
    f.end();
    expect(f.feed).toEqual([]);
  });

  it("a closed link draws no hurt arc, even one taken just before", () => {
    const f = new FightView();
    f.read(client([damaged(5)]), 1000);
    expect(f.hurts.some((h) => h.life > 0)).toBe(true);
    f.end();
    expect(f.hurts.every((h) => h.life === 0)).toBe(true);
  });

  it("a closed link shows no wait", () => {
    const f = new FightView();
    f.read(client([kill(SEAT, 4)], { over: true, ticksLeft: 640 }), 0, true);
    f.end();
    expect([f.dead, f.killer, f.nextMatch]).toEqual([false, undefined, null]);
  });

  it("a player dead when the link closes stays down on the picture left held; one alive does not", () => {
    const f = new FightView();
    f.read(client([kill(SEAT, 4)]), 0);
    expect([f.dead, f.down]).toEqual([true, true]);
    f.end();
    f.end();
    expect([f.dead, f.down]).toEqual([false, true]);
    const g = new FightView();
    g.read(client([kill(SEAT, 4)]), 0);
    g.read(client([back(SEAT)]), 100);
    g.read(client([]), 200);
    expect([g.dead, g.down]).toEqual([false, false]);
    g.end();
    expect(g.down).toBe(false);
  });

  const fresh = (): OwnFall => ({ at: null, died: false, lived: false });

  it("the own view falls for a death seen in this session: the body drawn alive and later dead, the Kill missed", () => {
    const f = new FightView(),
      fall = fresh();
    f.read(client([]), 0);
    expect(fallFrom(fall, f, true, 0).at, "alive: no fall").toBeNull();
    f.read(client([]), 1000, true);
    expect(fallFrom(fall, f, false, 1000).at, "drawn alive, now dead: down").toBe(1000);
    expect(fallFrom(fall, f, false, 1200).at, "the same fall").toBe(1000);
    f.read(client([back(SEAT)]), 1800);
    f.read(client([]), 1900);
    expect(fallFrom(fall, f, true, 1900).at, "up again").toBeNull();
  });

  it("a Kill naming the player lays the view down on its own, in a session begun dead", () => {
    const k = new FightView(),
      heard = fresh();
    k.read(client([]), 0, true);
    expect(fallFrom(heard, k, false, 0).at, "joined dead: stands").toBeNull();
    k.read(client([kill(SEAT, 4)]), 100, true);
    expect(fallFrom(heard, k, false, 100).at, "the Kill heard: down").toBe(100);
  });

  it("a link lost after a death seen in the session stays down until the next session begins", () => {
    const f = new FightView(),
      fall = fresh();
    f.read(client([]), 0);
    fallFrom(fall, f, true, 0);
    f.read(client([kill(SEAT, 4)]), 1000, true);
    expect(fallFrom(fall, f, false, 1000).at).toBe(1000);
    f.end();
    expect(fallFrom(fall, f, null, 1500).at, "the link lost: the same fall, not begun again").toBe(1000);
    expect(fallenView((1500 - fall.at!) / 1000, 1.6, 0.4, 0, 0).y, "still on the ground").toBeCloseTo(DEAD_EYE, 9);
    expect(fallFrom(fall, f, null, 1600).at, "joining again, nothing read yet").toBe(1000);
    f.read(client([]), 1700, true);
    expect(fallFrom(fall, f, false, 1700).at, "rejoined dead: the server's fresh body is no corpse").toBeNull();
  });

  it("a break joiner whose first match state is already the new match's stands until placed; a death once placed lays it down", () => {
    const h = new FightView(),
      joined = fresh();
    h.read(client([]), 0, true);
    for (let t = 1000; t < 1150; t += 16)
      expect(fallFrom(joined, h, false, t).at, `${t - 1000} ms into the new match, not placed yet`).toBeNull();
    expect(fallFrom(joined, h, true, 1150).at, "placed").toBeNull();
    h.read(client([]), 2000, true);
    expect(fallFrom(joined, h, false, 2000).at, "killed once placed, the Kill missed: down").toBe(2000);
  });

  it("a link blip mid-match and a rejoin waiting to be placed: no fall", () => {
    const b = new FightView(),
      blip = fresh();
    b.read(client([]), 0);
    fallFrom(blip, b, true, 0);
    b.end();
    expect(fallFrom(blip, b, null, 100).at, "the link lost while alive").toBeNull();
    b.read(client([]), 200, true);
    expect(fallFrom(blip, b, false, 200).at, "rejoined, dead by the server's word").toBeNull();
  });

  it("a reload while dead mid-match: no fall", () => {
    const r = new FightView(),
      reload = fresh();
    r.read(client([]), 0, true);
    expect([r.down, fallFrom(reload, r, false, 0).at, fallFrom(reload, r, false, 500).at]).toEqual([true, null, null]);
  });

  it('the replay names its victim as the feed does: the scoreboard\'s label for a blank name marked made, and "player" with no score', () => {
    const me = (name: string): Score => ({
      bot: false,
      ping: null,
      finish: null,
      inPlay: false,
      team: null,
      number: null,
      who: 7,
      seat: SEAT,
      kills: 0,
      deaths: 0,
      assists: 0,
      name,
    });
    const f = new FightView();
    f.read(client([kill(SEAT, 5)], null, board([me("Gull")])), 0);
    expect([f.victimName, f.victimMade]).toEqual(["Gull", false]);
    f.read(client([kill(SEAT, 5)], null, board([me("")])), 100);
    expect([f.victimName, f.victimMade]).toEqual(["player 7", true]);
    f.read(client([kill(SEAT, 5)]), 200);
    expect([f.victimName, f.victimMade]).toEqual(["player", true]);
  });
});

it("a new round forgets the wait of the last one's Kill", () => {
  const f = new FightView();
  f.read(client([kill(SEAT, 4)], { over: false, ticksLeft: 640 }), 0);
  f.read(client([], { over: true, ticksLeft: 640 }), 16);
  expect(f.killBack, "the break keeps it").toBe(3 * TICK_RATE);
  f.read(client([], { over: false, ticksLeft: 9000 }), 32);
  expect(f.killBack).toBe(0);
});

it("names those killed until the tick they are due back, and forgets them with the match or the link", () => {
  const score = (seat: number, who: number) => ({ seat, who, name: "" }) as unknown as Score,
    scores = board([score(4, 14), score(5, 15)]),
    f = new FightView();
  const read = (tick: number, over: boolean, ...victims: number[]) => {
    const kills = victims.map((v) => Object.assign(kill(v, SEAT), { tick }));
    f.read({ ...client(kills, { over, ticksLeft: 640 }, scores), tick }, 0);
    return f.downs();
  };
  expect(read(100, false, 4)).toEqual([14]);
  expect(read(150, false, 5)).toEqual([14, 15]);
  expect(read(100 + 3 * TICK_RATE, false), "the first due back").toEqual([15]);
  expect(read(101 + 3 * TICK_RATE, true), "the break keeps them").toEqual([15]);
  expect(read(102 + 3 * TICK_RATE, false), "a new match").toEqual([]);
  expect(read(500, false, 4)).toEqual([14]);
  f.end();
  expect(f.downs(), "the link closed").toEqual([]);
});
