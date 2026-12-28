import { clock, counted, killsText, moreLine, ranked, scoreOf, type Ranked, type Row } from "../net/scoreboard.ts";
import { kd, named, OVER_FOOT, placeOf, placeText, rankText, statCells, statHeads } from "./scoreBoard.ts";
import { screenStyle } from "./screenKit.ts";
import { cssHue } from "./palette.ts";
// The match summary, up by itself in the break once a match is over: the result, why it ended, the player's own line,
// everyone's best with the player's own row pinned under them, and the wait for the next. Laid out on the shared screen
// rules (screenKit); Tab still opens the full scoreboard over it.

/** The player's own line. */
interface OwnLine {
  kills: number;
  deaths: number;
  score: number;
  kd: string;
  place: string;
}
/** The list, ranked as the board ranks it (kills, then deaths). `rows` its best, `own` the player's row when it is not
 *  among them, `more` and `moreKills` the rows left out and their kills, `left` how many of those left the match. `list`
 *  everyone the wheel brings into view, best first. */
interface Table {
  rows: Ranked[];
  own: Ranked | null;
  more: number;
  moreKills: number;
  left: number;
  list: Ranked[];
}
/** What the summary shows. `sub` the board's line under the headline (the winner, else the leader's kills); `ended` why
 *  the match ended; `you` null when the player has no row or joined once it was over, `late` then the line saying so. */
export interface Summary {
  result: { text: string; tone: string };
  sub: { name: { text: string; made: boolean } | null; text: string } | null;
  ended: string;
  you: OwnLine | null;
  late: string;
  table: Table;
  next: number;
  goal: string;
  /** Over a loading screen or a lost link: what the wait is on, and whether the next match has begun. */
  back?: { line: string; begun: boolean };
}

/** A window under this height (px) is short for the summary. */
const SHORT_SUM = 900;
/** Rows the list shows at most above the player's pinned own row. The window's height may hold fewer (summaryFit). */
export const SOLO_ROWS = 12;

/** The lines a list takes under its heads: its rows, the more line or the gap above a pinned row, that row. */
const linesOf = (t: Table) => Math.max(1, t.rows.length) + (t.more || t.own ? 1 : 0) + (t.own ? 1 : 0);
/** `t` in at most `lines` lines. */
function fitted(t: Table, lines: number): Table {
  if (linesOf(t) <= lines) return t;
  const keep = (k: number) => {
    const n = Math.max(1, k),
      cut = t.rows.slice(n),
      own = t.own ?? cut.find((x) => x.you) ?? null,
      out = cut.filter((x) => x !== own);
    return {
      ...t,
      rows: t.rows.slice(0, n),
      own,
      more: t.more + out.length,
      moreKills: t.moreKills + out.reduce((k, x) => k + x.kills, 0),
    };
  };
  const most = keep(lines - 1);
  return most.own ? keep(lines - 2) : most;
}

/** Rows of `t`'s list its lines leave out for the wheel to bring. */
const listHidden = (t: Table) =>
  t.rows.length + (t.own ? 1 : 0) > 1 ? t.list.length - t.rows.length - (t.own ? 1 : 0) : 0;
/** `t` turned `from` rows down in the lines it has: the player's own row in its place while that is in view, else held at the
 *  nearer end (`mineFirst`: the top). `at` the first and last places in view, that held row aside, and how many are out of view
 *  above and below. */
function turned(t: Table, from: number): Table & { at: [number, number, number, number]; mineFirst?: boolean } {
  const { list } = t,
    mine = list.findIndex((x) => x.you),
    fit = t.rows.length + (t.own ? 1 : 0);
  if (mine < 0)
    return { ...t, rows: list.slice(from, from + fit), at: [from + 1, from + fit, from, list.length - from - fit] };
  const rows = list.filter((x) => !x.you).slice(from, from + fit - 1);
  if (mine >= from + fit)
    return { ...t, rows, own: list[mine], at: [from + 1, from + fit - 1, from, list.length - from - fit] };
  rows.splice(Math.max(0, mine - from), 0, list[mine]);
  return {
    ...t,
    rows,
    own: null,
    at: [mine < from ? from + 2 : from + 1, from + fit, from, list.length - from - fit],
    mineFirst: mine < from,
  };
}

/** The summary laid out for a window `width` by `height` px, its top `clear` px left free, from its CSS in --u (6 px + 0.85 vmin), inside the screen's
 *  padding at each end: its list cut to what fits, and whether it takes the smaller headline (`short`), as a short window
 *  does and a taller one whose list would else be cut. */
export function summaryFit(width: number, height: number, s: Summary, clear = 0): { short: boolean; table: Table } {
  const u = 6 + 0.0085 * Math.min(width, height),
    line = 2.35 * u;
  const lay = (short: boolean) => {
    // The headline, the line saying why it ended and the line between.
    const hero = (short ? 3.4 + 2 * 0.55 : 9.2) * u + Math.max(12, 0.88 * u) + 1.1 * u;
    const ends = 2 * (short ? Math.max(u, 0.025 * height) : Math.max(2 * u, 0.05 * height));
    // The title line, the gaps, the player's line, the list's frame and heads, the foot and the ends.
    const room = height - clear - (2.45 * u + 2 + 5 * 1.1 * u + hero + 5.8 * u + 4 + 5.32 * u + 1 + 2.6 * u + ends),
      lines = Math.floor(room / line);
    return { short, table: fitted(s.table, lines), whole: linesOf(s.table) <= lines };
  };
  const roomy = height - clear < SHORT_SUM ? null : lay(false),
    { whole, ...fit } = roomy?.whole ? roomy : lay(true);
  return fit;
}

/** The summary of a match over from the board's rows (best first, as sent) and the seconds to the next. */
export function summaryOf(rows: readonly Row[], secondsLeft: number, killLimit: number): Summary {
  const here = rows.filter(counted),
    me = rows.find((r) => r.you && !r.gone),
    you = me && counted(me) ? me : undefined;
  const place = placeOf(here),
    lead = here[0],
    r = named(rows, place),
    list = ranked(here);
  const best = list.slice(0, SOLO_ROWS),
    own = list.find((x) => x.you),
    pinned = own && !best.includes(own) ? own : null;
  // Leavers who played take no place: they are in the more line, so its count and kills add up to the match's.
  const left = rows.filter((x) => x.gone && (x.kills || x.deaths)),
    out = [...list.filter((x) => !best.includes(x) && x !== pinned), ...left];
  const limited = killLimit > 0 && killLimit < 0xffff;
  return {
    result: { text: r.text, tone: r.tone },
    sub: r.winner
      ? { name: { text: r.winner.name, made: r.winner.made }, text: ` wins · ${killsText(r.winner.kills)}` }
      : lead
        ? { name: null, text: `${killsText(lead.kills)} · ${list.length} ${list.length === 1 ? "player" : "players"}` }
        : null,
    ended: limited && rows.some((x) => x.kills >= killLimit) ? "Kill limit reached" : "Time ran out",
    you: you
      ? {
          kills: you.kills,
          deaths: you.deaths,
          score: scoreOf(you),
          kd: kd(you.kills, you.deaths),
          place: placeText(place),
        }
      : null,
    late: me && !you ? "No place: you joined after the match started or scored nothing" : "",
    table: {
      rows: best,
      own: pinned,
      more: out.length,
      moreKills: out.reduce((n, x) => n + x.kills, 0),
      left: left.length,
      list,
    },
    next: Math.max(0, secondsLeft),
    goal: limited ? `First to ${killLimit}` : "",
  };
}

/** How long the player's own death screen keeps the screen once a match ends on it, how long the killer's view is held
 *  once its replay has played out, and the break the summary always gets. */
export const DEATH_FIRST_S = 3,
  REPLAY_HOLD_S = 1,
  SUMMARY_LEAST_S = 5;
/** Whether the summary waits for the player's death screen: for DEATH_FIRST_S after a death, or while the killer's view
 *  replays and REPLAY_HOLD_S after (`replayLeft` its seconds still to play, negative once held, NaN with none), but never
 *  into the last SUMMARY_LEAST_S of the break. `deadFor` is null while alive; `breakLeft` is Infinity before the match's end. */
export const summaryWaits = (deadFor: number | null, replayLeft: number, breakLeft: number) =>
  deadFor !== null && (deadFor < DEATH_FIRST_S || replayLeft > -REPLAY_HOLD_S) && breakLeft > SUMMARY_LEAST_S;

/** How long the summary is held for the next life once its break is over, before the wait is told again, s. */
export const LIFE_HOLD_S = 3;
export interface SummaryFrame {
  /** The match is over: the summary is due. */ over: boolean;
  /** The scoreboard is held up in its place. */ board: boolean;
  /** The Kill the player is dead of (FightView.killedAt), ms; null alive. */ death: number | null;
  /** summaryWaits' replayLeft and breakLeft. */ replayLeft: number;
  breakLeft: number;
  now: number;
}
/** The break's order: a death's own screen and replay, then the summary. Once the summary is due the replay is ended for
 *  good (`endReplay`) and the death is done with (`deathDone`): nothing of it shows again until the next life. `keep`: the
 *  break is over with the player not placed yet, the summary as last filled stays up until then. */
export function summaryOrder() {
  let done: number | null = null,
    ended = NaN,
    wasOver = false;
  return (f: SummaryFrame): { up: boolean; keep: boolean; endReplay: boolean; deathDone: boolean } => {
    const due = f.over && !summaryWaits(f.death === null ? null : (f.now - f.death) / 1000, f.replayLeft, f.breakLeft);
    const taken = due && !f.board;
    if (f.death !== done) done = null;
    if (taken) done = f.death;
    if (due) {
      ended = NaN;
      wasOver = f.over;
    } else if (Number.isNaN(ended)) ended = f.now;
    const keep = !due && done !== null && wasOver && f.now - ended < LIFE_HOLD_S * 1000;
    if (!due && !keep) done = null;
    return { up: (due || keep) && !f.board, keep: keep && !f.board, endReplay: taken, deathDone: done !== null };
  };
}

const CSS = `
/* one width for every part */
.hf-ms{--w:min(96vw,calc(72 * var(--u)));z-index:28;pointer-events:none;justify-content:center;padding:max(calc(2 * var(--u)),5vh) 0;--t-label:max(12px,calc(.85 * var(--u)));--ink2:#bcc4cc}
.hf-ms{border-top:0 solid transparent}
.hf-ms.up{display:flex}
/* over the loading screen (index.html #boot, z 100), which a finished load fades out */
.hf-ms.kept{z-index:101;background:#0b0d0f padding-box;-webkit-backdrop-filter:none;backdrop-filter:none}
#boot.done~.hf-ms.kept{display:none}
.hf-ms .hero{display:flex;flex-direction:column;align-items:center;gap:calc(1 * var(--u));padding:calc(1 * var(--u)) 0;color:var(--c)}
.hf-ms .hero>b{font:700 calc(5.2 * var(--u))/1 BS,sans-serif;letter-spacing:.16em;text-indent:.16em;text-transform:uppercase;text-shadow:0 .08em .5em rgba(0,0,0,.6)}
.hf-ms .hero.long>b{font-size:calc(3.6 * var(--u))}
/* a short window: a smaller headline, so the list keeps more rows */
.hf-ms.short{padding:max(calc(1 * var(--u)),2.5vh) 0}
.hf-ms.short .hero{gap:calc(.55 * var(--u));padding:0}
.hf-ms.short .hero>b{font-size:calc(3.4 * var(--u))}.hf-ms.short .hero.long>b{font-size:calc(2.8 * var(--u))}
.hf-ms .hero>span{font:600 calc(1.1 * var(--u))/1 BS,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#c3cad1}
.hf-ms .hero>span bdi{color:#f2f4f6}
.hf-ms .hero>em{font:500 var(--t-small)/1 BS,sans-serif;font-style:normal;letter-spacing:.14em;text-transform:uppercase;color:var(--ink2)}
.hf-ms .win{--c:${cssHue("win")}}.hf-ms .level{--c:var(--acc)}
.hf-ms .tn{--c:#c3cad1}
.hf-ms .cols{grid-template-columns:minmax(0,1fr)}
.hf-ms section.scr-panel{border-top:calc(.22 * var(--u)) solid var(--c)}
.hf-ms .mine{grid-column:1/-1;--c:var(--acc);display:grid;grid-template-columns:minmax(0,1.6fr) repeat(4,minmax(0,1fr));align-items:center;gap:var(--rgap)}
.hf-ms .mine .who{display:flex;flex-direction:column;gap:calc(.45 * var(--u));padding-left:calc(.4 * var(--u))}
.hf-ms .mine .who>b{font:600 var(--t-num)/1.1 BS,sans-serif;color:#ffd98c}
.hf-ms .mine .who>.scr-head{height:auto}
.hf-ms .stat{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(.45 * var(--u));height:calc(4.2 * var(--u));margin:0}
.hf-ms .stat b{font:600 calc(2.1 * var(--u))/1 BS,sans-serif}
.hf-ms .stat small,.hf-ms .row.head{font:600 var(--t-label)/1 BS,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#b4bdc6}
.hf-ms .late{grid-column:1/-1;--c:var(--acc);padding:calc(1 * var(--u));text-align:center;font-size:calc(1.15 * var(--u));color:#e6eaee}
.hf-ms h3.scr-head{color:var(--c)}
.hf-ms h3 .by{margin-left:auto;letter-spacing:.12em;color:var(--ink2)}
.hf-ms .row{display:grid;grid-template-columns:calc(2.2 * var(--u)) minmax(0,1fr) repeat(3,calc(2.8 * var(--u))) calc(4.2 * var(--u));column-gap:calc(.6 * var(--u));align-items:center;height:var(--row);padding:0 calc(.7 * var(--u)) 0 calc(.3 * var(--u));border-left:2px solid transparent}
.hf-ms .row.head{height:calc(1.5 * var(--u));background:none}
.hf-ms .row>:nth-child(n+3),.hf-ms .rk{text-align:right;font-variant-numeric:tabular-nums}
.hf-ms .row.head>:nth-child(n+3),.hf-ms .row.head .rk{margin-right:-.14em}
.hf-ms .row.more{display:flex;padding:0 calc(1 * var(--u));color:#a3adb7;font-weight:500;background:rgba(255,255,255,.02)}
.hf-ms .row.head .on{color:#f2f4f6;text-decoration:underline 2px var(--c);text-underline-offset:.35em}
.hf-ms .rk{color:var(--ink2)}
.hf-ms .row.gone{opacity:.45}
.hf-ms .row.you{background:linear-gradient(90deg,rgba(220,171,85,.3),rgba(220,171,85,.1));border-left-color:var(--acc)}
.hf-ms .row.you .rk,.hf-ms .row.you bdi{color:#ffd98c}
.hf-ms .row.gap{height:calc(1.1 * var(--u));background:none;justify-content:center;display:flex;align-items:center;color:var(--ink2);letter-spacing:.3em}
.hf-ms .empty{display:flex;align-items:center;justify-content:center;height:var(--row);margin-top:var(--rgap);color:#a3adb7;border:1px dashed rgba(255,255,255,.1);box-sizing:border-box}
.hf-ms .nm{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:calc(.45 * var(--u));min-width:0}
.hf-ms bdi{overflow:hidden;text-overflow:ellipsis;white-space:pre;font-weight:600}
.hf-ms .made{opacity:.75}
.hf-ms .k{font-weight:600;font-size:calc(1.1 * var(--u))}
.hf-ms .d{color:#c3cad1}
/* the way out and the clock to the next match share the last line */
.hf-ms .scr-hints{justify-content:space-between}
.hf-ms .next{display:flex;align-items:baseline;gap:calc(.6 * var(--u));font-size:var(--t-label);letter-spacing:.14em;text-transform:uppercase;color:var(--ink2)}
.hf-ms .next b{font:600 calc(1.6 * var(--u))/1 BS,sans-serif;letter-spacing:.04em;color:#f2f4f6;font-variant-numeric:tabular-nums}`;

/** Wheel travel (px) that moves the list a row. */
const WHEEL_ROW = 40;
/** The summary screen: `show` puts it up with `s`, or down for null, redrawn only when what it shows changes. `keptOne`:
 *  the one over a loading screen, with no play under it. */
export function matchSummary(keptOne = false) {
  const h = (tag: string, cls = "", ...kids: (Node | string)[]) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...kids);
    return e;
  };
  screenStyle("hf-ms-css", CSS);
  const root = h("div", `hf-scr hf-ms${keptOne ? " kept" : ""}`);
  document.body.append(root);
  let shown = "",
    last: Summary | null = null,
    clear = 0,
    from = 0,
    hidden = 0,
    wheeled = 0;
  const name = (text: string, made: boolean) => h("bdi", made ? "made" : "", text);
  const line = (r: Ranked) =>
    h(
      "div",
      `scr-row row${r.you ? " you" : ""}`,
      h("span", "rk", rankText(r)),
      h("span", "nm", name(r.name, r.made)),
      ...statCells(r).map((c) => h("span", c.cls, c.text)),
    );
  const wheelText = (first: number, end: number, above: number, below: number, of: number) =>
    `${first}–${end} of ${of} · ${[...(above ? [`${above} more above`] : []), ...(below ? [`${below} more below`] : [])].join(", ")} · mouse wheel`;
  // The caption stands where places are skipped: under the player's row held at the top, else under the list.
  const table = (t: Table & { at?: [number, number, number, number]; mineFirst?: boolean }) => {
    const rows = t.rows.map(line);
    const more = t.more
      ? [
          h(
            "div",
            "scr-row row more",
            t.at
              ? `${t.mineFirst ? "··· " : ""}${wheelText(...t.at, t.list.length)}${t.left ? ` · ${t.left} left` : ""}`
              : moreLine(t.more, t.left, t.moreKills),
          ),
        ]
      : t.own
        ? [h("div", "scr-row row gap", "···")]
        : [];
    return h(
      "section",
      "scr-panel tn",
      h("h3", "scr-head", "Players", h("span", "by", "Ranked by kills")),
      // The underline marks the column the list is ranked by.
      h(
        "div",
        "row head",
        h("span", "rk", "#"),
        h("span", "", "Player"),
        ...statHeads().map((head) => h("span", head === "K" ? "on" : "", head)),
      ),
      ...(!rows.length
        ? [h("div", "empty", "Nobody on this side"), ...more]
        : t.mineFirst
          ? [rows[0], ...more, ...rows.slice(1)]
          : [...rows, ...more]),
      ...(t.own ? [line(t.own)] : []),
    );
  };
  const draw = (s: Summary) => {
    const { short, table: fit } = summaryFit(innerWidth, innerHeight, s, clear);
    hidden = listHidden(fit);
    from = Math.min(from, hidden);
    root.style.borderTopWidth = `${clear}px`;
    root.classList.toggle("short", short);
    const top = h(
      "div",
      "scr-top",
      h("h2", "", "Match over"),
      h("span", "end", "All against all", ...(s.goal ? [` · ${s.goal}`] : [])),
    );
    const sub = s.sub
      ? [h("span", "", ...(s.sub.name ? [name(s.sub.name.text, s.sub.name.made)] : []), s.sub.text)]
      : [];
    // A long headline on one line, so a short window keeps the header and the clock.
    const hero = h(
      "div",
      `hero ${s.result.tone}${s.result.text.length > 12 ? " long" : ""}`,
      h("b", "", s.result.text),
      ...sub,
      h("em", "", s.ended),
    );
    const stat = (n: string | number, label: string) =>
      h("div", "scr-row stat", h("b", "", String(n)), h("small", "", label));
    const own = s.you
      ? h(
          "section",
          "scr-panel mine",
          h("div", "who", h("h3", "scr-head", "Your match"), h("b", "", s.you.place)),
          stat(s.you.kills, "Kills"),
          stat(s.you.deaths, "Deaths"),
          stat(s.you.kd, "K/D"),
          stat(s.you.score, "Score"),
        )
      : s.late
        ? h("section", "scr-panel late", s.late)
        : null;
    const next = s.back?.begun
      ? h("span", "next", "The next match is under way")
      : h("span", "next", "Next match", h("b", "", clock(s.next)));
    root.replaceChildren(
      top,
      hero,
      h("div", "scr-cols cols", ...(own ? [own] : []), table(hidden ? turned(fit, from) : fit)),
      h("div", "scr-hints", h("span", "", s.back ? s.back.line : OVER_FOOT[1]), next),
    );
  };
  // Caught before play reads it: a turn moves the list and nothing in play. One over the menu is the menu's.
  addEventListener(
    "wheel",
    (e) => {
      if (!last || !hidden || !(keptOne || (e.target as Element | null)?.tagName === "CANVAS")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      wheeled += e.deltaMode ? e.deltaY * WHEEL_ROW : e.deltaY;
      const rows = Math.trunc(wheeled / WHEEL_ROW),
        to = Math.min(hidden, Math.max(0, from + rows));
      wheeled -= rows * WHEEL_ROW;
      if (to !== from) {
        from = to;
        draw(last);
      }
    },
    { capture: true, passive: false },
  );
  return {
    /** `top` px at the window's top are left free, for a message there. */
    show(s: Summary | null, top = 0) {
      const key = s ? JSON.stringify([s, innerWidth, innerHeight, top]) : "";
      if (key === shown) return;
      if (!key !== !shown) {
        root.classList.toggle("up", !!s);
        if (!keptOne) document.body.classList.toggle("hf-sum-up", !!s);
        from = wheeled = 0;
      }
      shown = key;
      last = s;
      clear = top;
      if (s) draw(s);
    },
  };
}
