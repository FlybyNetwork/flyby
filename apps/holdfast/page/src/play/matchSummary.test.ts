import { SOLO_ROWS } from "./matchSummary.ts";
import { placeText } from "./scoreBoard.ts";
import { describe, expect, it, vi } from "vitest";
import { scoreOf, type Row } from "../net/scoreboard.ts";
import {
  DEATH_FIRST_S,
  REPLAY_HOLD_S,
  SUMMARY_LEAST_S,
  summaryOf,
  summaryWaits,
  summaryOrder,
  LIFE_HOLD_S,
  type SummaryFrame,
  type Summary,
} from "./matchSummary.ts";

vi.mock("./settingsMenu.ts", () => ({ keyName: (code: string) => code }));

const row = (name: string, kills: number, deaths: number, o: Partial<Row> = {}): Row => ({
  who: 0,
  seat: null,
  name,
  made: false,
  kills,
  deaths,
  score: scoreOf({ kills }),
  you: false,
  gone: false,
  ping: 30,
  won: false,
  ...o,
});

describe("summaryOf", () => {
  // Best first, as the server sends it.
  const match = (you: string, extra: Row[] = []) => ({
    rows: [
      row("Kestrel", 20, 4, { won: true }),
      row("Vance", 15, 6),
      row("ash", 12, 5),
      row("Marrow", 9, 9),
      row("Lin", 4, 10),
      ...extra,
    ].map((r) => ({ ...r, you: r.name === you })),
  });
  const lists = (s: Summary) => s.table.rows.map((r) => `${r.rank} ${r.name}`);

  it("a player below the best is pinned under them with their true rank, the one their place gives", () => {
    const n = SOLO_ROWS + 2,
      rows = Array.from({ length: n }, (_, i) => row(`b${i}`, 60 - 2 * i, 5, { you: i === n - 1 })),
      s = summaryOf(rows, 9, 75);
    expect(s.table.rows.length).toBe(SOLO_ROWS);
    expect([s.table.own!.rank, s.table.own!.name]).toEqual([n, `b${n - 1}`]);
    expect(s.you!.place).toBe(placeText({ place: n, of: n, tied: false }));
  });

  it("with nobody named the winner it says so, and before the winner is told it names none", () => {
    const told = (won: boolean | null) =>
      summaryOf(
        match("ash").rows.map((r) => ({ ...r, won })),
        9,
        75,
      );
    expect([told(false).result, told(false).ended]).toEqual([{ text: "Nobody won", tone: "level" }, "Time ran out"]);
    expect(told(null).result.text).toBe("Final scores");
  });

  it("a leaver takes no place: in no list, not counted, their kills in the more line", () => {
    const s = summaryOf(
      match("ash").rows.map((r) => (r.name === "Vance" ? { ...r, gone: true } : r)),
      9,
      75,
    );
    expect(lists(s)).toEqual(["1 Kestrel", "2 ash", "3 Marrow", "4 Lin"]);
    expect(s.you!.place).toBe("2nd of 4");
    expect([s.table.more, s.table.moreKills]).toEqual([1, 15]);
  });

  it("players level on kills and deaths share a place, and the rows say the same", () => {
    const s = summaryOf([row("a", 5, 2), row("b", 5, 2, { you: true }), row("c", 1, 1)], 9, 0);
    expect(s.you!.place).toBe("Tied for 1st");
    expect(lists(s).slice(0, 2)).toEqual(["1 a", "1 b"]);
    expect([s.goal, s.ended]).toEqual(["", "Time ran out"]);
  });

  it("the headline is the place, the winner named under it as the board does, the player's card the place too", () => {
    const won = summaryOf(match("Kestrel").rows, 9, 30);
    expect([won.result.text, won.you!.place, won.sub, won.ended]).toEqual([
      "You won",
      "1st of 5",
      { name: null, text: "20 kills · 5 players" },
      "Time ran out",
    ]);
    const third = summaryOf(match("ash").rows, 9, 20);
    expect([third.result.text, third.sub, third.ended]).toEqual([
      "3rd of 5",
      { name: { text: "Kestrel", made: false }, text: " wins · 20 kills" },
      "Kill limit reached",
    ]);
    expect(lists(third)).toEqual(["1 Kestrel", "2 Vance", "3 ash", "4 Marrow", "5 Lin"]);
    // One who came in after it ended (Scoreboard.rows marks them) is listed last: no place, no count.
    const late = summaryOf(match("New", [row("New", 0, 0, { late: true })]).rows, 9, 30);
    expect([late.you, late.result.text, late.sub!.text, late.table.rows.length]).toEqual([
      null,
      "Final scores",
      " wins · 20 kills",
      5,
    ]);
    expect(late.late).toMatch(/joined after the match started/);
  });
});

describe("summaryWaits: the player's own death screen comes first", () => {
  it("alive: the summary is up at once", () => expect(summaryWaits(null, NaN, 10)).toBe(false));
  it("dead in the last second: it waits for the death screen, and while the killer's view replays", () => {
    expect(summaryWaits(0.5, NaN, 10)).toBe(true);
    expect(summaryWaits(DEATH_FIRST_S + 1, 2, 7)).toBe(true);
    expect(summaryWaits(DEATH_FIRST_S, NaN, 7)).toBe(false);
  });
  it("a replay played out holds the killer's last frame only briefly, though the killer's view is still set", () => {
    expect(summaryWaits(DEATH_FIRST_S + 1, -REPLAY_HOLD_S / 2, 8)).toBe(true);
    expect(summaryWaits(DEATH_FIRST_S + 1, -REPLAY_HOLD_S, 8)).toBe(false);
    expect(summaryWaits(DEATH_FIRST_S + 4, -4, 8)).toBe(false);
  });
  it("out of a match still going: the replay plays out first, however little is left on its clock", () => {
    expect(summaryWaits(DEATH_FIRST_S + 1, 2, Infinity)).toBe(true);
    expect(summaryWaits(DEATH_FIRST_S + 1, -REPLAY_HOLD_S, Infinity)).toBe(false);
  });
  it("never into the last seconds of the break", () => expect(summaryWaits(0.5, 2, SUMMARY_LEAST_S)).toBe(false));
});

describe("the order of a match's end on the player's death", () => {
  const run = () => {
    const step = summaryOrder(),
      f: SummaryFrame = { over: false, board: false, death: null, replayLeft: NaN, breakLeft: Infinity, now: 0 };
    return (now: number, set: Partial<SummaryFrame> = {}) => step(Object.assign(f, set, { now }));
  };
  it("the summary ends a replay for good, and nothing of the death shows from then to the next life", () => {
    const at = run();
    expect(at(1000, { death: 1000, over: true, breakLeft: 15, replayLeft: 3 })).toEqual({
      up: false,
      keep: false,
      endReplay: false,
      deathDone: false,
    });
    expect(at(4500, { replayLeft: -0.5 }).endReplay).toBe(false);
    expect(at(5100, { replayLeft: -1.1 })).toEqual({ up: true, keep: false, endReplay: true, deathDone: true });
    // The board held up over the break, and let go.
    expect(at(6000, { replayLeft: NaN, board: true })).toEqual({
      up: false,
      keep: false,
      endReplay: false,
      deathDone: true,
    });
    expect(at(7000, { board: false }).up).toBe(true);
    // The break is over, the player not placed yet: the summary as last filled, not the death.
    expect(at(16000, { over: false, breakLeft: Infinity })).toEqual({
      up: true,
      keep: true,
      endReplay: false,
      deathDone: true,
    });
    expect(at(16040, { board: true })).toEqual({ up: false, keep: false, endReplay: false, deathDone: true });
    expect(at(16060, { board: false, death: null })).toEqual({
      up: false,
      keep: false,
      endReplay: false,
      deathDone: false,
    });
    // The next death is its own.
    expect(at(30000, { death: 30000 }).deathDone).toBe(false);
  });
  it("holds for the next life no longer than LIFE_HOLD_S", () => {
    const at = run();
    at(9000, { death: 1000, over: true, breakLeft: 3 });
    expect(at(12000, { over: false, breakLeft: Infinity }).up).toBe(true);
    expect(at(12000 + LIFE_HOLD_S * 1000)).toEqual({ up: false, keep: false, endReplay: false, deathDone: false });
  });
  it("alive at the end, the summary is up at once and gone at once", () => {
    const at = run();
    expect(at(1000, { over: true, breakLeft: 15 }).up).toBe(true);
    expect(at(16000, { over: false }).up).toBe(false);
  });
});
