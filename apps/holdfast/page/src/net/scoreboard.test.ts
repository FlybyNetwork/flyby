import { describe, it, expect } from "vitest";
import {
  Scoreboard,
  clock,
  fold,
  killsText,
  moreLine,
  panelOf,
  ranked,
  shownName,
  stripOf,
  type Folded,
  type Row,
} from "./scoreboard.ts";
import { placeOf, placeText } from "../play/scoreBoard.ts";
import type { Score, ServerMsg } from "./protocol.ts";

const score = (who: number, name: string, seat: number | null = who): Score => ({
  bot: false,
  ping: null,
  finish: null,
  inPlay: false,
  team: null,
  number: null,
  who,
  seat,
  name,
  kills: 0,
  deaths: 0,
  assists: 0,
});
const board = (scores: Score[], more: Partial<Extract<ServerMsg, { kind: "matchState" }>> = {}) => {
  const b = new Scoreboard();
  b.take({
    kind: "matchState",
    killLimit: 20,
    matchNumber: 1,
    teams: null,
    over: false,
    ticksLeft: 640,
    scores,
    ...more,
  });
  return b;
};
const row = (name: string, more: Partial<Row> = {}): Row => ({
  who: 0,
  seat: null,
  name,
  made: false,
  kills: 0,
  deaths: 0,
  score: 0,
  you: false,
  gone: false,
  ping: null,
  ...more,
});
/** `n` rows named by their place in the list, the player's at `you`. */
const rows = (n: number, you: number) =>
  Array.from({ length: n }, (_, i) => row(`p${i + 1}`, { who: i + 1, you: i === you }));
const text = (lines: readonly (Row | Folded)[]) =>
  lines.map((l) => ("more" in l ? `+${l.more}${l.left ? ` (${l.left} left)` : ""}` : l.name)).join(" ");

describe("the scoreboard as shown", () => {
  it("a name with nothing to see in it is no name: the player gets a label made here, marked as made", () => {
    for (const blank of [
      "",
      "   ",
      "\u3164\u3164",
      "\u200b\u2060",
      "\u115f\u1160\uffa0",
      "\u2800 \u2800",
      "\ufe0f",
      "\u2003\u3000",
      // Marks with no letter under them, and the invisible ones past the first plane.
      "\u{E0100}",
      "\u0301\u0301",
      "\u{16FE4}",
      "\u{1D159}",
    ])
      expect(shownName(score(4, blank)), JSON.stringify(blank)).toEqual({ text: "player 4", made: true });
    for (const name of ["Gull", "שלום", "名前", "a\u200bb", ".", "🙂"])
      expect(shownName(score(4, name))).toEqual({ text: name, made: false });
    expect(shownName(score(9, "\u3164")).text).toBe("player 9");
  });

  it("a player who types another's made label is told apart from them: theirs is a name, not made", () => {
    const b = board([score(3, ""), score(5, "player 3")]);
    expect(b.rows(3).map((r) => [r.name, r.made])).toEqual([
      ["player 3", true],
      ["player 3", false],
    ]);
  });

  it("rows carry the counts, the score and whose they are; the name is the name alone", () => {
    const b = board([
      { ...score(1, "Pike  99 / 0  (you)", null), kills: 4, deaths: 2 },
      { ...score(2, "Gull", 6), kills: 1, deaths: 3, ping: 24 },
    ]);
    expect(b.rows(6)).toEqual([
      row("Pike  99 / 0  (you)", { who: 1, kills: 4, deaths: 2, score: 400, gone: true }),
      row("Gull", { who: 2, seat: 6, kills: 1, deaths: 3, score: 100, you: true, ping: 24 }),
    ]);
  });

  it("says on the strip the player's kills, the leader's, the time and the kills that win, and once over only that it is", () => {
    const scores = [
      { ...score(1, "a"), kills: 7 },
      { ...score(2, "b"), kills: 5 },
    ];
    expect(new Scoreboard().killLimit).toBe(0);
    expect(stripOf(new Scoreboard(), 1, 64)).toBeNull();
    const b = board(scores);
    expect(b.killLimit).toBe(20);
    expect(stripOf(b, 2, 64)).toEqual({ left: "You 5", mid: "0:10", right: "Top 7", lead: 1, goal: "first to 20" });
    expect(stripOf(b, 1, 64)?.lead, "level with the top").toBeNull();
    expect(stripOf(board(scores, { over: true }), 2, 64)).toMatchObject({ mid: "Match over", goal: "" });
  });

  it("time left reads as minutes and seconds", () => {
    expect([clock(0), clock(5), clock(65), clock(600), clock(-3), clock(59.9)]).toEqual([
      "0:00",
      "0:05",
      "1:05",
      "10:00",
      "0:00",
      "0:59",
    ]);
  });

  it("one wording of a kill count and of the rows left out, for the board and the summary", () => {
    expect([killsText(0), killsText(1), killsText(2)]).toEqual(["0 kills", "1 kill", "2 kills"]);
    expect([moreLine(3, 0, 0), moreLine(3, 2, 1)]).toEqual(["3 more", "3 more (2 left) · 1 kill"]);
  });
});

describe("the board's ranks and places", () => {
  it("ranks best first as sent, level rows sharing a rank, those gone after them unranked", () => {
    const b = board([
      { ...score(1, "x"), kills: 4 },
      { ...score(2, "y", null), kills: 4 },
      { ...score(3, "z"), kills: 4 },
      { ...score(4, "w"), kills: 4, deaths: 1 },
      { ...score(5, "v", null), deaths: 1 },
      score(6, "nothing done", null),
    ]);
    const p = panelOf(b.rows(3), 8);
    expect([p.kills, p.lines.map((l) => ("rank" in l ? `${l.rank}${l.name}${l.you ? "*" : ""}` : l))]).toEqual([
      16,
      ["1x", "1z*", "3w", "0y", "0v"],
    ]);
    expect(ranked([])).toEqual([]);
  });

  it("every place counts only those still here, and two level for first both hear the tie", () => {
    const place = (list: Row[], who: string) => placeOf(list.map((r) => ({ ...r, you: r.name === who })));
    const field = [row("Gone", { kills: 30, gone: true }), row("A", { kills: 25 }), row("Me", { kills: 20 })];
    expect(["A", "Me"].map((w) => placeText(place(field, w)))).toEqual(["1st of 2", "2nd of 2"]);
    expect(place(field, "nobody")).toEqual({ place: 0, of: 2, tied: false });
    const level = [row("A", { kills: 20 }), row("Me", { kills: 20 })];
    expect(["A", "Me"].map((w) => placeText(place(level, w)))).toEqual(["Tied for 1st", "Tied for 1st"]);
  });
});

describe("a list longer than the board", () => {
  it("keeps its top and the player, and says how many it leaves out", () => {
    expect(text(fold(rows(8, 7), 8))).toBe("p1 p2 p3 p4 p5 p6 p7 p8");
    expect(text(fold(rows(20, 2), 8)), "the player near the top").toBe("p1 p2 p3 p4 p5 p6 p7 +13");
    expect(text(fold(rows(20, 15), 8)), "further down, their own line is last").toBe("p1 p2 p3 p4 p5 p6 +13 p16");
    expect(text(fold(rows(20, -1), 8)), "not on any line").toBe("p1 p2 p3 p4 p5 p6 p7 +13");
  });

  it("keeps the killer's row as it does the player's, each in its place below the line of those left out", () => {
    expect(text(fold(rows(20, 2), 8, 13))).toBe("p1 p2 p3 p4 p5 p6 +13 p13");
    expect(text(fold(rows(20, 15), 8, 13))).toBe("p1 p2 p3 p4 p5 +13 p13 p16");
    expect(text(fold(rows(20, 15), 8, 4))).toBe("p1 p2 p3 p4 p5 p6 +13 p16");
  });

  it("folds those who left first; past that they are counted with those here folded, never dropped", () => {
    const mixed = rows(10, 2).map((r, i) => ({ ...r, gone: i % 2 === 1 && i < 9 }));
    expect(text(fold(mixed, 8))).toBe("p1 p3 p5 p7 p9 p10 p2 +3 (3 left)");
    expect(text(fold(mixed, 6))).toBe("p1 p3 p5 p7 p9 +5 (4 left)");
  });

  it("with room for few lines keeps the player first, then the leader, then the killer", () => {
    const shown = (you: number, killer: number) =>
      [1, 2, 3, 4, 5].map((most) => text(fold(rows(11, you), most, killer)));
    expect(shown(6, 10)).toEqual(["p7", "+10 p7", "p1 +9 p7", "p1 +8 p7 p10", "p1 p2 +7 p7 p10"]);
    expect(shown(0, 11).slice(0, 3)).toEqual(["p1", "p1 +10", "p1 +9 p11"]);
  });

  it("shows the player's row at every length, wherever the player and the killer are, with and without leavers, and its lines add up", () => {
    for (const leavers of [0, 3])
      for (let n = 2; n <= 14; n++)
        for (let you = 0; you < n - leavers; you++)
          for (const keep of [null, ...Array.from({ length: n }, (_, i) => i)]) {
            const r = rows(n, you).map((x, i) => ({ ...x, who: i, kills: n - i, gone: i >= n - leavers }));
            for (let most = 1; most <= 14; most++) {
              const lines = fold(r, most, keep),
                kept = lines.filter((l): l is Row => !("more" in l)),
                more = lines.filter((l) => "more" in l) as Folded[];
              const at = `${n} rows, you ${you}, killer ${keep}, ${leavers} leavers, ${most} lines`;
              expect(
                kept.some((l) => l.you),
                at,
              ).toBe(true);
              expect(lines.length, at).toBeLessThanOrEqual(most);
              // One line of a longer list holds the player's row alone, with no room for a more line.
              if (most === 1 && n > 1) continue;
              expect(kept.length + more.reduce((k, f) => k + f.more, 0), at).toBe(n);
              expect(kept.reduce((k, l) => k + l.kills, 0) + more.reduce((k, f) => k + f.kills, 0), at).toBe(
                r.reduce((k, l) => k + l.kills, 0),
              );
            }
          }
  });
});
