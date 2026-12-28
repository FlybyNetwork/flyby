import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ranked, sawInPlay, Scoreboard, seenInPlay, type Row, type Seen } from "../net/scoreboard.ts";
import {
  BOARD_FADE_MS,
  BOARD_MIN_K,
  BOARD_U,
  boardRows,
  NARROW,
  OVER_FOOT,
  scoreBoard,
  type BoardView,
} from "./scoreBoard.ts";
import { matchSummary, summaryFit, summaryOf } from "./matchSummary.ts";
import { decodeServer, encodeServer, type Score } from "../net/protocol.ts";

vi.mock("./settingsMenu.ts", () => ({ keyName: (code: string) => code }));

// The few DOM calls the board makes, kept as plain state to read back: no DOM library is in the repo.
class El {
  className = "";
  text = "";
  style: Record<string, string> = Object.defineProperty({}, "setProperty", {
    value: (k: string, v: string) => {
      this.style[k] = v;
    },
  });
  children: (El | string)[] = [];
  constructor(readonly tag: string) {}
  fade: { keys: Keyframe[]; reverse: boolean; ms: number; currentTime: number; on: boolean } | null = null;
  animate(keys: Keyframe[], o: { duration: number; direction: string }) {
    const a = {
      keys,
      reverse: o.direction === "reverse",
      ms: o.duration,
      currentTime: 0,
      on: true,
      pause() {},
      cancel() {
        a.on = false;
      },
    };
    this.fade = a;
    return a;
  }
  /** Its opacity as drawn: the fade's at its time, else whole while up. */
  get opacity() {
    const a = this.fade?.on ? this.fade : null;
    return !this.className.split(" ").includes("up")
      ? 0
      : a
        ? a.reverse
          ? 1 - a.currentTime / a.ms
          : a.currentTime / a.ms
        : 1;
  }
  readonly classList = {
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
    toggle: (c: string, on: boolean) => {
      const s = new Set(this.className.split(" ").filter(Boolean));
      if (on) s.add(c);
      else s.delete(c);
      this.className = [...s].join(" ");
      return on;
    },
  };
  set textContent(t: string) {
    this.text = t;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  append(...c: (El | string)[]) {
    this.children.push(...c);
  }
  replaceChildren(...c: (El | string)[]) {
    this.children = c;
  }
  get firstChild() {
    return this.children[0];
  }
  get firstElementChild() {
    return this.children.find((c) => typeof c !== "string");
  }
  querySelectorAll(): El[] {
    return [];
  }
  /** Every element under this one, itself first, whose class list holds each of `cls`. */
  all(...cls: string[]): El[] {
    const mine = cls.every((c) => this.className.split(" ").includes(c)) ? [this as El] : [];
    return [...mine, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all(...cls)))];
  }
  one(...cls: string[]): El {
    const [e] = this.all(...cls);
    if (!e) throw new Error(`no .${cls.join(".")}`);
    return e;
  }
  bdi(): El[] {
    return [
      ...(this.tag === "bdi" ? [this as El] : []),
      ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.bdi())),
    ];
  }
}
const doc = {
  head: new El("head"),
  body: new El("body"),
  createElement: (tag: string) => new El(tag),
  getElementById: () => null,
};
const g = globalThis as Record<string, unknown>,
  saved = {
    document: g.document,
    innerWidth: g.innerWidth,
    innerHeight: g.innerHeight,
    matchMedia: g.matchMedia,
    addEventListener: g.addEventListener,
  };
/** The listeners the summary puts on the window: its wheel. */
const wheels: ((e: object) => void)[] = [];
// The window's height as the styles see it, to the fraction of a pixel: each query the code asks, kept to compare with the styles'.
const asked: string[] = [];
beforeAll(() => {
  g.document = doc;
  g.innerWidth = 1920;
  g.innerHeight = 1080;
  g.addEventListener = (kind: string, f: (e: object) => void) => {
    if (kind === "wheel") wheels.push(f);
  };
  g.matchMedia = (q: string) => {
    asked.push(q);
    const max = Number(/^\(max-height:([\d.]+)px\)$/.exec(q)![1]);
    return {
      get matches() {
        return (g.innerHeight as number) <= max;
      },
    };
  };
});
afterAll(() => {
  Object.assign(g, saved);
});

/** The board's height in px with `n` rows, from its CSS (in --u): the panel is its gap, top rule, padding, heading, column
 *  heads and rows. A short window keeps no room for the death line, which sits in its top bar. */
function laidOut(w: number, h: number, over: boolean, n: number): number {
  const u = 6 + 0.0085 * Math.min(w, h),
    b = BOARD_U,
    row = 1.75 + 0.06;
  return (
    Math.max(2 * u, 0.07 * h) +
    b.px +
    u * (b.top + b.score + (over ? b.result + b.foot : h < 700 ? 0 : b.death) + b.bottom) +
    u * (1.1 + 0.22 + 0.3 + 2 + 1.5 + 0.8 + n * row)
  );
}

const row = (name: string, o: Partial<Row> = {}): Row => ({
  who: 0,
  seat: null,
  name,
  made: false,
  kills: 0,
  deaths: 0,
  score: 0,
  you: false,
  gone: false,
  ping: 30,
  ...o,
});
const view = (o: Partial<BoardView>): BoardView => ({
  rows: [],
  over: false,
  secondsLeft: 200,
  killLimit: 75,
  death: null,
  ...o,
});
const sc = (who: number, kills: number, o: Partial<Score> = {}): Score => ({
  who,
  seat: who,
  name: `p${who}`,
  kills,
  deaths: 0,
  assists: 0,
  team: null,
  number: null,
  bot: false,
  ping: 30,
  finish: null,
  inPlay: false,
  ...o,
});
const board = () => {
  const b = scoreBoard();
  return {
    show: (v: BoardView | null) => {
      b.show(v);
      return doc.body.children.at(-1) as El;
    },
  };
};

describe("the held scoreboard", () => {
  it("fades in and out over its time, turns back midway from where it got to, and is put away only once faded", () => {
    const b = scoreBoard(),
      root = doc.body.children.at(-1) as El,
      v = view({ rows: [row("Me", { you: true })] }),
      T = BOARD_FADE_MS;
    const at = (up: boolean, now: number, cover = false) => {
      b.show(up ? v : null, now, cover);
      return [root.opacity, root.className.includes("up"), doc.body.className.includes("hf-board-up")];
    };
    expect(at(true, 0)).toEqual([0, true, true]);
    expect(at(true, T / 2)).toEqual([0.5, true, true]);
    expect(at(true, T)).toEqual([1, true, true]);
    expect(at(false, 200)).toEqual([1, true, true]);
    expect(at(false, 200 + T / 4)).toEqual([0.75, true, true]);
    // Turned back with a quarter faded: from three quarters up, no jump.
    expect(at(true, 200 + T / 4)).toEqual([0.75, true, true]);
    expect(at(true, 200 + T / 4 + T / 8)).toEqual([0.875, true, true]);
    expect(at(true, 200 + T / 2)).toEqual([1, true, true]);
    expect(at(false, 400)).toEqual([1, true, true]);
    expect(at(false, 400 + T - 1)[1]).toBe(true);
    expect(at(false, 400 + T)).toEqual([0, false, false]);
    // In place of the summary it is up at once, and fades out as ever.
    expect(at(true, 600, true)).toEqual([1, true, true]);
    expect(at(false, 700)).toEqual([1, true, true]);
    expect(at(false, 700 + T)).toEqual([0, false, false]);
    // In place of the dead panel (a death line to show) at once too; alive again, it fades in.
    const dead = view({ rows: v.rows, death: { how: "Drowned", by: null, gun: "", wait: "" } });
    b.show(dead, 900);
    expect([root.opacity, root.className.includes("up")]).toEqual([1, true]);
    b.show(null, 1000);
    b.show(null, 1000 + T);
    expect(at(true, 1200)).toEqual([0, true, true]);
    // As drawn, by its keyframes: no text through the first quarter, while the blur comes up to 6 px; then both to full.
    const back = doc.body.children.at(-2) as El,
      drawn = (keys: Keyframe[], p: number, k: string) => {
        const o = keys.map((x, i) => x.offset ?? i / (keys.length - 1)),
          j = Math.max(0, o.findIndex((x) => x >= p) - 1),
          f = (p - o[j]!) / (o[j + 1]! - o[j]!);
        const v = (x: Keyframe) =>
          k === "opacity" ? Number(x.opacity) : Number(/blur\((\d+)px/.exec(String(x.backdropFilter))![1]);
        return v(keys[j]!) + f * (v(keys[j + 1]!) - v(keys[j]!));
      };
    const [text, blur] = [root.fade!.keys, back.fade!.keys];
    expect([0, 0.125, 0.25, 0.5, 1].map((p) => [drawn(text, p, "opacity"), drawn(blur, p, "blur")])).toEqual([
      [0, 0],
      [0, 3],
      [0, 6],
      [1 / 3, 7.333333333333333],
      [1, 10],
    ]);
    expect(blur.map((x) => x.backdropFilter)).toEqual([
      "blur(0px) saturate(1)",
      "blur(6px) saturate(.8)",
      "blur(10px) saturate(.7)",
    ]);
  });
  it("tells a short window by the styles' own query, so the two agree at a fractional height", () => {
    asked.length = 0;
    const b = board(),
      was = g.innerHeight,
      rows = [row("Me", { you: true }), row("Them")];
    const death = {
      how: "Killed by",
      by: { text: "WOLFGANG_MAXWELL", made: false },
      gun: "Warden · head",
      wait: "Back in 4 s",
    };
    const css = doc.head.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
    try {
      expect(asked.length).toBeGreaterThan(0);
      for (const q of new Set(asked)) expect(css).toContain(`@media ${q}{`);
      expect(css.match(/@media \(max-height[^)]*\)/g)!.every((m) => asked.includes(m.slice(7)))).toBe(true);
      // 699.99 is not short to either; 699.5, which a browser gives code as a whole 700, is short to both.
      g.innerHeight = 699.99;
      expect(b.show(view({ rows, death })).one("scr-top").all("death")).toHaveLength(0);
      g.innerHeight = 699.5;
      expect(b.show(view({ rows, death })).one("scr-top").all("death")).toHaveLength(1);
    } finally {
      g.innerHeight = was;
    }
  });

  it("once over: the result as a headline and the way back as the last line", () => {
    const win = board().show(
      view({
        rows: [row("Me", { you: true, kills: 75, won: true }), row("Them", { kills: 60, won: false })],
        over: true,
      }),
    );
    expect(win.one("result").className).toBe("result win");
    expect((win.one("result").children[0] as El).tag).toBe("b");
    expect(win.one("result").textContent).toBe("You won75 kills · 2 players");
    expect(win.one("hints").textContent).toBe(OVER_FOOT.join(""));
    // The winner is the one named, though they have left.
    const gone = board().show(
      view({
        rows: [row("Me", { you: true, kills: 60, won: false }), row("Left", { gone: true, kills: 75, won: true })],
        over: true,
      }),
    );
    expect([gone.one("result").className, gone.one("result").textContent]).toEqual([
      "result level",
      "1st of 1Left wins · 75 kills",
    ]);
  });
  it("dying hangs the death line under the board, in room kept for it, so nothing moves", () => {
    const b = board(),
      rows = [row("Me", { you: true })],
      drowned = { how: "Drowned", by: null, gun: "", wait: "" };
    const order = (r: El) =>
      r.children.map((c) =>
        (c as El).className
          .split(" ")
          .find((k) => ["scr-top", "score", "cols", "death", "result", "hints"].includes(k)),
      );
    const last = (r: El) => (r.one("cols").children.at(-1) as El).className;
    const alive = b.show(view({ rows }));
    expect([order(alive), last(alive), alive.className.split(" ").includes("play")]).toEqual([
      ["scr-top", "score", "cols"],
      "scr-panel tn",
      true,
    ]);
    const dead = b.show(view({ rows, death: drowned }));
    expect([order(dead), last(dead), dead.className.split(" ").includes("play")]).toEqual([
      ["scr-top", "score", "cols"],
      "death",
      true,
    ]);
    // Once over there is no death line and no room kept for it.
    const over = b.show(view({ rows, over: true, death: drowned }));
    expect([order(over), over.all("death").length, over.className.split(" ").includes("play")]).toEqual([
      ["scr-top", "result", "score", "cols", "hints"],
      0,
      false,
    ]);
  });
  it("holds as many rows as the parts its CSS lays out leave room for", () => {
    expect(
      [
        [2560, 1440],
        [1920, 1080],
        [1066, 600],
      ].map(([w, h]) => [boardRows(w, h, false), boardRows(w, h, true)]),
    ).toEqual([
      [26, 25],
      [22, 21],
      [17, 12],
    ]);
    // One row more than it says would pass the window's foot, as the CSS lays the board out.
    for (const [w, h] of [
      [1066, 600],
      [1024, 576],
      [960, 540],
      [1280, 560],
      [1366, 768],
      [1920, 1080],
      [2560, 1440],
    ])
      for (const over of [false, true]) {
        const n = boardRows(w, h, over);
        expect([laidOut(w, h, over, n) <= h, laidOut(w, h, over, n + 1) > h], `${w}x${h}, over ${over}`).toEqual([
          true,
          true,
        ]);
      }
  });
  it("while dead: who killed the player, as a name apart from a made label, the gun and the wait", () => {
    const b = board(),
      rows = [row("Me", { you: true })];
    const death = { how: "Killed by", gun: "Warden · head", wait: "Back in 4 s" };
    const named = b.show(view({ rows, death: { ...death, by: { text: "player 3", made: false } } })).one("death");
    expect(named.bdi().map((e) => [e.className, e.textContent])).toEqual([["", "player 3"]]);
    expect([
      named.one("who").textContent,
      (named.children.at(-1) as El).tag,
      (named.children.at(-1) as El).textContent,
    ]).toEqual(["Killed byplayer 3Warden · head", "b", "Back in 4 s"]);
    const made = b.show(view({ rows, death: { ...death, by: { text: "player 3", made: true } } })).one("death");
    expect(made.bdi().map((e) => e.className)).toEqual(["made"]);
    const drowned = b
      .show(view({ rows, death: { how: "Drowned", by: null, gun: "", wait: "Back in 2 s" } }))
      .one("death");
    expect([
      drowned.bdi().length,
      drowned.one("who").children.map((c) => [(c as El).tag, (c as El).textContent]),
    ]).toEqual([0, [["strong", "Drowned"]]]);
  });
  it("on a short window the top bar gives way for the killer's name in order, the gun first, and only as far as it must", () => {
    const b = board(),
      was = g.innerHeight,
      rows = [row("Me", { you: true })],
      by = { text: "WWWWWWWWWWWWWWWW", made: false };
    const dead = { how: "Killed by", by, gun: "Warden", wait: "Back in 4 s" };
    // Laid out by hand: the killer's part of the line is too wide until `gone` parts of the bar have been taken out.
    const left = (height: number, gone: number, o: Partial<BoardView> = {}) => {
      g.innerHeight = height;
      const took: string[] = [],
        proto = El.prototype as unknown as Record<string, unknown>;
      Object.assign(proto, { clientWidth: 100, querySelector: (q: string) => ({ remove: () => took.push(q) }) });
      Object.defineProperty(proto, "scrollWidth", {
        configurable: true,
        get(this: El) {
          return this.className === "who" && took.length < gone ? 101 : 100;
        },
      });
      try {
        b.show(null);
        b.show(view({ rows, death: dead, ...o }));
        return took;
      } finally {
        for (const k of ["clientWidth", "scrollWidth", "querySelector"]) delete proto[k];
      }
    };
    try {
      expect([0, 1, 2, 9].map((n) => left(640 + n / 100, n))).toEqual([
        [],
        ["em"],
        ["em", "h2"],
        ["em", "h2", ".end", "small"],
      ]);
      expect(
        [left(1080, 9), left(640, 9, { over: true }), left(640, 9, { death: null })],
        "a tall window, a match over, nobody dead",
      ).toEqual([[], [], []]);
    } finally {
      g.innerHeight = was;
    }
  });
  it("under the board on a narrow window the wait goes to a line under the killer's name, not past the edge", () => {
    board();
    expect(doc.head.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("")).toContain(
      ".hf-sb .cols>.death{flex-wrap:wrap}",
    );
    // The rows leave the wrapped line its room.
    expect(boardRows(NARROW - 1, 900, false)).toBeLessThan(boardRows(NARROW, 900, false));
  });
  it("the board and the summary count the same players for a place: all who played, scored or not, and no newcomer of the break", () => {
    // Each its own match: the page remembers who it saw in play by match number.
    let match = 100;
    const heard = (...boards: [boolean, Score[]][]) => {
      const b = new Scoreboard(),
        n = ++match;
      for (const [over, scores] of boards)
        b.take({ kind: "matchState", over, ticksLeft: 0, scores, teams: null, killLimit: 30, matchNumber: n });
      return b;
    };
    const card = (b: Scoreboard, seat: number) =>
      (
        board()
          .show(view({ rows: b.rows(seat), over: true }))
          .one("side", "l").children[1] as El
      ).textContent;
    const both = (b: Scoreboard, seat: number) => [
      card(b, seat),
      summaryOf(b.rows(seat), 9, 30).you?.place ?? summaryOf(b.rows(seat), 9, 30).late,
    ];
    // One who played and scored nothing is placed, and so is an idle bot.
    const idle = [sc(1, 3), sc(2, 0)];
    expect(both(heard([false, idle], [true, idle]), 2)).toEqual(["You2nd of 2", "2nd of 2"]);
    const bot = [sc(1, 5), sc(2, 2), sc(3, 1), sc(4, 0, { bot: true, ping: null })];
    expect(both(heard([false, bot], [true, bot]), 3)).toEqual(["You3rd of 4", "3rd of 4"]);
    // The break: a newcomer listed after the match ended counts on neither screen, and has no place on either.
    const brk = heard([false, idle], [true, [...idle, sc(3, 0)]]);
    expect(both(brk, 2)).toEqual(["You2nd of 2", "2nd of 2"]);
    expect(both(brk, 3)).toEqual(["You", "No place: you joined after the match started or scored nothing"]);
    expect(
      (
        board()
          .show(view({ rows: brk.rows(2), over: true }))
          .one("scr-top").children[1] as El
      ).textContent,
    ).toBe("2 players");
    // Seated in the break with no board of the match in play heard: the player's own row, with nothing scored, is the newcomer.
    expect(both(heard([true, [...idle, sc(3, 0)]]), 3)).toEqual([
      "You",
      "No place: you joined after the match started or scored nothing",
    ]);
    // A new match: everyone in its first board played it.
    const next = heard([false, idle], [true, [...idle, sc(3, 0)]]);
    next.take({
      kind: "matchState",
      over: false,
      ticksLeft: 9,
      scores: [sc(1, 0), sc(2, 0), sc(3, 0)],
      teams: null,
      killLimit: 30,
      matchNumber: 5,
    });
    next.take({
      kind: "matchState",
      over: true,
      ticksLeft: 9,
      scores: [sc(1, 1), sc(2, 0), sc(3, 0)],
      teams: null,
      killLimit: 30,
      matchNumber: 5,
    });
    expect(both(next, 3)).toEqual(["YouTied 2nd of 3", "Tied 2nd of 3"]);
  });
  it("a rejoin in the break, on a new scoreboard, is not told it joined late when it played", () => {
    const take = (b: Scoreboard, over: boolean, scores: Score[], matchNumber: number) => {
      b.take({ kind: "matchState", over, ticksLeft: 0, scores, teams: null, killLimit: 30, matchNumber });
      return b;
    };
    // The page remembers who was seen in play, so the new client's board starts from it.
    const both = [sc(1, 3), sc(2, 0)];
    take(new Scoreboard(), false, both, 63);
    const f = take(new Scoreboard(), true, [...both, sc(3, 0)], 63);
    expect([
      f.rows(2).find((r) => r.you)?.late,
      summaryOf(f.rows(2), 9, 30).you?.place,
      f.rows(2).find((r) => r.who === 3)?.late,
    ]).toEqual([undefined, "2nd of 2", true]);
  });
  it("who played is kept for its server run only: on a server made anew, whose matches number from 1 again, a newcomer is not taken for one who did", () => {
    const take = (b: Scoreboard, over: boolean, scores: Score[], run: string) => {
      b.take({ kind: "matchState", over, ticksLeft: 0, scores, teams: null, killLimit: 30, matchNumber: 1 }, run);
      return b;
    };
    const late = (b: Scoreboard) =>
      b
        .rows(1)
        .filter((r) => r.late)
        .map((r) => r.who);
    take(new Scoreboard(), false, [sc(1, 3), sc(2, 0)], "7");
    const kept = JSON.parse(JSON.stringify(seenInPlay())) as Seen;
    expect(
      late(take(new Scoreboard(), true, [sc(1, 3), sc(2, 0), sc(3, 0)], "7")),
      "back in the break of the same run",
    ).toEqual([3]);
    sawInPlay(kept);
    const anew = take(new Scoreboard(), false, [sc(1, 0)], "8");
    expect(late(take(anew, true, [sc(1, 0), sc(2, 0)], "8")), "the page loaded again, on a server made anew").toEqual([
      2,
    ]);
  });
  it("a late row takes no rank index, and the board never names one leader or runner-up", () => {
    const rows = [
      row("Me", { kills: 5, you: true, who: 1 }),
      row("New", { who: 2, late: true }),
      row("Low", { who: 3, deaths: 2 }),
    ];
    expect(ranked(rows).map((r) => r.rank)).toEqual([1, 0, 2]);
    expect(
      board()
        .show(view({ rows, over: true }))
        .one("side", "r").textContent,
    ).toContain("Low");
  });
  it("places count those still here: the rank column, the card and the headline agree past a leaver who scored more", () => {
    const rows = [
      row("Gone", { gone: true, kills: 30 }),
      row("A", { kills: 25, won: true }),
      row("Me", { you: true, kills: 20, won: false }),
    ];
    for (const over of [false, true]) {
      const root = board().show(view({ rows, over }));
      const ranks = root.all("scr-row").map((r) => [r.bdi()[0].textContent, r.one("rk").textContent]);
      const card = (root.one("side", "l").children[1] as El).textContent;
      expect([ranks, card, (root.one("scr-top").children[1] as El).textContent], `over ${over}`).toEqual([
        [
          ["A", "1"],
          ["Me", "2"],
          ["Gone", "–"],
        ],
        "You2nd of 2",
        "2 players",
      ]);
      if (over) expect(root.one("result").textContent).toBe("2nd of 2A wins · 25 kills");
    }
  });
  it('two level for first see the same tie everywhere, in play and once over: nobody is named the winner, each card names the other "Tied"', () => {
    const a = row("A", { kills: 20 }),
      me = row("Me", { kills: 20 });
    for (const rows of [
      [{ ...me, you: true }, a],
      [{ ...a, you: true }, me],
    ]) {
      const play = board().show(view({ rows })),
        them = rows.find((r) => !r.you)!.name;
      expect([
        (play.one("side", "l").children[1] as El).textContent,
        (play.one("side", "r").children[1] as El).textContent,
      ]).toEqual(["YouTied for 1st", `Tied${them}`]);
      const over = board().show(view({ rows, over: true }));
      expect([
        (over.one("side", "l").children[1] as El).textContent,
        over.one("result").className,
        over.one("result").textContent,
        (over.one("side", "r").children[1] as El).textContent,
      ]).toEqual(["YouTied for 1st", "result level", "Nobody won20 kills · 2 players", `Tied${them}`]);
    }
  });
  it("from a match state off the wire: the server's order, level rows sharing a rank, two players of one name two rows and only the local one marked", () => {
    const at = (who: number, seat: number | null, name: string, kills: number, deaths: number): Score => ({
      who,
      seat,
      name,
      kills,
      deaths,
      assists: 0,
      team: null,
      number: null,
      bot: false,
      ping: null,
      finish: null,
      inPlay: false,
    });
    const sent = decodeServer(
      encodeServer({
        kind: "matchState",
        matchNumber: 2,
        killLimit: 30,
        teams: null,
        over: false,
        ticksLeft: 600,
        scores: [
          at(4, 1, "Kit", 6, 2),
          at(9, 3, "Kit", 6, 2),
          at(2, 0, "Bo", 3, 3),
          at(5, 2, "", 3, 3),
          at(7, null, "Cy", 8, 0),
        ],
      }),
    );
    if (sent.kind !== "matchState") throw new Error("not a match state");
    const b = new Scoreboard();
    b.take(sent);
    for (const over of [false, true]) {
      const root = board().show(view({ rows: b.rows(3), over }));
      expect(
        root
          .all("scr-row")
          .map((r) => [
            r.bdi()[0].textContent,
            r.bdi()[0].className,
            r.one("rk").textContent,
            r.className.split(" ").includes("you"),
          ]),
        `over ${over}`,
      ).toEqual([
        ["Kit", "", "1", false],
        ["Kit", "", "1", true],
        ["Bo", "", "3", false],
        ["player 5", "made", "3", false],
        ["Cy", "", "–", false],
      ]);
      expect((root.one("side", "l").children[1] as El).textContent, `over ${over}`).toBe("YouTied for 1st");
    }
  });

  it("a leaver with a kill or a death is a greyed row at the foot with no rank or ping; one with neither is not shown", () => {
    const rows = [
      row("A", { kills: 5 }),
      row("Me", { you: true }),
      row("Left", { gone: true, kills: 3, deaths: 4, ping: 80 }),
      row("Idle", { gone: true }),
    ];
    const lines = board().show(view({ rows })).all("scr-row");
    expect(
      lines.map((r) => [
        r.bdi()[0].textContent,
        r.className.includes("gone"),
        r.one("rk").textContent,
        r.one("k").textContent,
        r.one("d").textContent,
        r.one("p").textContent,
      ]),
    ).toEqual([
      ["A", false, "1", "5", "0", "30"],
      ["Me", false, "2", "0", "0", "30"],
      ["Left", true, "–", "3", "4", "–"],
    ]);
  });
});

describe("the list on the match summary", () => {
  const ended = (own: number, n = 16) =>
    summaryOf(
      Array.from({ length: n }, (_, i) => row(`p${i}`, { who: i + 1, kills: 30 - i, deaths: 5, you: i === own })),
      9,
      30,
    );
  /** The list's lines as drawn: names, and the more line's text. */
  const listed = () =>
    (doc.body.children.at(-1) as El)
      .all("scr-panel")
      .find((p) => p.tag === "section" && p.className.includes("tn"))!
      .all("scr-row")
      .map((l) => l.bdi()[0]?.textContent ?? l.textContent);
  const turner = () => (deltaY: number) =>
    wheels.at(-1)!({
      deltaY,
      deltaMode: 0,
      target: { tagName: "CANVAS" },
      preventDefault: () => {},
      stopImmediatePropagation: () => {},
    });
  it("reaches every player of the match with the wheel, the player's own row always in view and the list no taller", () => {
    const was = [g.innerWidth, g.innerHeight];
    try {
      for (const [w, h] of [
        [1920, 1080],
        [1366, 768],
        [1280, 720],
        [2560, 1440],
      ])
        for (const own of [0, 7, 15, -1]) {
          [g.innerWidth, g.innerHeight] = [w, h];
          const sum = matchSummary(),
            turn = turner(),
            at = `${w}x${h}, own ${own}`;
          sum.show(ended(own));
          const tall = listed().length,
            seen = new Set<string>();
          for (let i = 0; i < 20; i++) {
            const names = listed();
            expect(names.length, at).toBe(tall);
            expect(new Set(names).size, at).toBe(tall);
            if (own >= 0) expect(names, at).toContain(`p${own}`);
            for (const n of names) seen.add(n);
            turn(40);
          }
          expect(
            Array.from({ length: 16 }, (_, i) => `p${i}`).filter((p) => !seen.has(p)),
            at,
          ).toEqual([]);
          turn(-9999);
          expect(listed()[0], at).toBe("p0");
        }
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
  it("says which places of the list are in view, and keeps the leavers named", () => {
    const was = [g.innerWidth, g.innerHeight];
    [g.innerWidth, g.innerHeight] = [1366, 768];
    try {
      matchSummary().show(ended(15));
      const turn = turner(),
        more = () => listed().find((n) => n.includes("of 16"));
      const k = listed().length - 2;
      expect(more()).toBe(`1–${k} of 16 · ${15 - k} more below · mouse wheel`);
      expect(listed().at(-1)).toBe("p15");
      turn(80);
      expect(more()).toBe(`3–${k + 2} of 16 · 2 more above, ${13 - k} more below · mouse wheel`);
      const s = ended(15);
      matchSummary().show({ ...s, table: { ...s.table, left: 1 } });
      expect(more()).toBe(`1–${k} of 16 · ${15 - k} more below · mouse wheel · 1 left`);
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
  it("turned to the end says nothing is below, and marks the places skipped under the player's own row held at the top", () => {
    const was = [g.innerWidth, g.innerHeight];
    [g.innerWidth, g.innerHeight] = [1280, 720];
    try {
      matchSummary().show(ended(1));
      const turn = turner(),
        k = listed().length - 1;
      turn(9999);
      const rows = listed();
      expect(rows.slice(0, 3)).toEqual([
        "p1",
        `··· ${18 - k}–16 of 16 · ${16 - k} more above · mouse wheel`,
        `p${17 - k}`,
      ]);
      expect([rows.length, rows.at(-1)]).toEqual([k + 1, "p15"]);
      turn(-9999);
      expect(listed().slice(0, 2)).toEqual(["p0", "p1"]);
      expect(listed().at(-1)).toBe(`1–${k} of 16 · ${16 - k} more below · mouse wheel`);
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
  it("keeps clear of a message along the top of the window: moved down by its height, its list cut to what is left", () => {
    const was = [g.innerWidth, g.innerHeight];
    try {
      for (const [w, h] of [
        [1280, 720],
        [1366, 768],
      ]) {
        const s = ended(15);
        [g.innerWidth, g.innerHeight] = [w, h];
        const sum = matchSummary(),
          root = doc.body.children.at(-1) as El;
        sum.show(s, 48);
        expect(root.style.borderTopWidth).toBe("48px");
        // As much room as in a window that much shorter, its type the size of the whole window's.
        const free = summaryFit(w, h, s),
          kept = summaryFit(w, h, s, 48),
          rows = (f: typeof free) => f.table.rows.length;
        expect(rows(kept), `${w}x${h}`).toBeGreaterThanOrEqual(2);
        expect(rows(kept), `${w}x${h}`).toBeLessThan(rows(free));
        sum.show(s);
        expect(root.style.borderTopWidth).toBe("0px");
      }
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
});

describe("the rows of the board and the summary", () => {
  const css = () => doc.head.textContent;
  const lines = (r: El) => r.all("scr-row").filter((e) => !e.className.includes("head"));
  const named = (r: El, name: string) => lines(r).find((e) => e.bdi()[0]?.textContent === name)!;
  const crowd = (n: number, own = 0) =>
    Array.from({ length: n }, (_, i) => row(`p${i}`, { who: i + 1, kills: 40 - i, you: i === own }));

  it("the summary says how many rows its list leaves out, with or without the player pinned under it", () => {
    const listed = (rows: Row[]) => {
      matchSummary().show(summaryOf(rows, 9, 0xffff));
      return lines(doc.body.children.at(-1) as El)
        .filter((l) => !l.className.includes("stat"))
        .map((l) => l.bdi()[0]?.textContent ?? l.textContent);
    };
    expect(listed(crowd(8, 7))).toEqual(["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"]);
    expect(listed(crowd(16)).slice(-2)).toEqual(["p11", "1–12 of 16 · 4 more below · mouse wheel"]);
    expect(listed(crowd(16, 15)).slice(-2)).toEqual(["1–12 of 16 · 3 more below · mouse wheel", "p15"]);
  });
  it("numbers are right-aligned in tabular figures, on the board and the summary", () => {
    expect(css()).toContain(".hf-sb .row>:not(.nm){text-align:right}");
    expect(css()).toContain(".hf-sb .row>:not(.nm){font-variant-numeric:tabular-nums}");
    expect(css()).toContain(
      ".hf-ms .row>:nth-child(n+3),.hf-ms .rk{text-align:right;font-variant-numeric:tabular-nums}",
    );
    expect(css()).not.toMatch(/\.hf-(sb|ms) \.row>[^{]*\{text-align:center/);
  });
  it("a long name ends in an ellipsis and its tag sits in its own column at the name's end", () => {
    expect(css()).toContain(".hf-sb bdi{min-width:0;overflow:hidden;text-overflow:ellipsis");
    expect(css()).not.toContain("mask-image");
    const root = board().show(
      view({
        rows: [row("Me", { you: true }), row("Vance_TheExtremelyLongCallsign0", { who: 7 })],
        death: { how: "Killed by", by: null, gun: "", wait: "" },
        killer: 7,
      }),
    );
    expect(
      named(root, "Vance_TheExtremelyLongCallsign0")
        .one("nm")
        .children.map((c) => (c as El).className),
    ).toEqual(["", "tag kl"]);
    expect(css()).toContain(".hf-sb .nm{display:flex;align-items:center;gap:calc(.45 * var(--u));min-width:0}");
  });
  it("after a death the killer's row is marked, and not once the match is over", () => {
    const rows = [
      row("Me", { you: true, seat: 0, who: 1 }),
      row("Okonkwo", { kills: 4, seat: 5, who: 5 }),
      row("Other", { seat: 6, who: 6 }),
    ];
    const death = { how: "Killed by", by: { text: "Okonkwo", made: false }, gun: "Warden", wait: "Back in 4 s" };
    const dead = board().show(view({ rows, death, killer: 5 }));
    expect(
      lines(dead)
        .filter((l) => l.className.includes("killer"))
        .map((l) => [l.bdi()[0].textContent, l.one("tag").textContent]),
    ).toEqual([["Okonkwo", "KILLER"]]);
    expect(
      lines(board().show(view({ rows, death, killer: 5, over: true }))).some((l) => l.className.includes("killer")),
    ).toBe(false);
  });
  it("tags every player dead and due back, the player by their own death line, and nobody once the match is over", () => {
    const rows = [
      row("Me", { you: true, who: 1 }),
      row("Okonkwo", { who: 5 }),
      row("Other", { who: 6 }),
      row("Left", { who: 7, kills: 1, gone: true }),
    ];
    const tagged = (o: Partial<BoardView>) =>
      lines(board().show(view({ rows, down: [6, 7], ...o })))
        .filter((l) => l.className.includes(" down") && l.one("dead").textContent === "DEAD")
        .map((l) => l.bdi()[0].textContent)
        .sort();
    const death = { how: "Killed by", by: { text: "Okonkwo", made: false }, gun: "Warden", wait: "Back in 4 s" };
    expect(tagged({})).toEqual(["Other"]);
    expect(tagged({ death, killer: 5 })).toEqual(["Me", "Other"]);
    expect(tagged({ over: true })).toEqual([]);
  });
  it("held into the match's end or the next match, fits the board again for what it then shows", () => {
    const was = [g.innerWidth, g.innerHeight];
    try {
      for (const [w, h, n] of [
        [1066, 600, 8],
        [1920, 1080, 12],
      ]) {
        g.innerWidth = w;
        g.innerHeight = h;
        const rows = crowd(n),
          b = board();
        const shown = (r: El) => [lines(r).length, r.all("more").length];
        b.show(view({ rows }));
        expect(shown(b.show(view({ rows, over: true }))), `${w}x${h} over, held from play`).toEqual([n, 0]);
        expect(shown(b.show(view({ rows }))), `${w}x${h} the next match, still held`).toEqual([n, 0]);
      }
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
  it("while up it shrinks for players who join rather than fold a row, and never grows back until opened again or resized", () => {
    const was = [g.innerWidth, g.innerHeight];
    g.innerWidth = 1280;
    g.innerHeight = 720;
    try {
      const rows = crowd(12),
        joined = crowd(18);
      const b = board(),
        k = (r: El) => Number(r.style["--k"]),
        folds = (r: El) => r.all("more").length;
      const at = k(b.show(view({ rows }))),
        full = b.show(view({ rows: joined }));
      expect([folds(full), k(full) < at], "six more join with the key held").toEqual([0, true]);
      const less = k(full);
      expect(k(b.show(view({ rows }))), "they leave: it does not grow under the eye").toBe(less);
      b.show(null);
      expect(k(b.show(view({ rows }))), "fitted again on the next opening").toBe(at);
      const tight = k(b.show(view({ rows: joined })));
      g.innerHeight = 1080;
      expect(k(b.show(view({ rows: joined }))), "and on a resize").toBeGreaterThan(tight);
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
  it("the killer's row is the killer's by lasting id, not every row bearing the name, nor the one now in their seat", () => {
    const rows = [
      row("Me", { you: true, seat: 0, who: 1 }),
      row("Okonkwo", { kills: 4, seat: 7, who: 7 }),
      row("Okonkwo", { kills: 1, seat: 9, who: 9 }),
      row("Okonkwo", { kills: 6, gone: true, who: 3 }),
    ];
    const death = { how: "Killed by", by: { text: "Okonkwo", made: false }, gun: "Warden", wait: "Back in 4 s" };
    const marked = (killer: number) =>
      lines(board().show(view({ rows, death, killer })))
        .filter((l) => l.className.includes("killer"))
        .map((l) => l.one("k").textContent);
    expect(marked(7)).toEqual(["4"]);
    // The killer left and a joiner took their seat 9: the mark stays with the leaver.
    expect(marked(3)).toEqual(["6"]);
  });
  it("on a short window the summary shows fewer rows, the rest in the more line", () => {
    const was = g.innerHeight;
    try {
      const s = summaryOf(crowd(16, 7), 9, 0xffff),
        [tall, short] = [1080, 720].map((h) => {
          g.innerHeight = h;
          matchSummary().show(s);
          const shown = lines(doc.body.children.at(-1) as El).map((l) => l.bdi()[0]?.textContent ?? l.textContent);
          expect(shown).toContain("p7");
          expect(shown.at(-1)).toMatch(/more below/);
          return shown.length;
        });
      expect(short).toBeLessThan(tall);
    } finally {
      g.innerHeight = was;
    }
  });
  it("the killer's row stays out of the more line while the player is dead, on a short window", () => {
    const was = [g.innerWidth, g.innerHeight];
    [g.innerWidth, g.innerHeight] = [1280, 720];
    try {
      const death = { how: "Killed by", by: { text: "p38", made: false }, gun: "Warden", wait: "Back in 4 s" };
      const shown = lines(board().show(view({ rows: crowd(40), death, killer: 39 })));
      expect([
        shown.at(-1)!.bdi()[0].textContent,
        shown.at(-1)!.className.includes("killer"),
        shown.at(-2)!.className.includes("more"),
      ]).toEqual(["p38", true, true]);
    } finally {
      [g.innerWidth, g.innerHeight] = was;
    }
  });
});
