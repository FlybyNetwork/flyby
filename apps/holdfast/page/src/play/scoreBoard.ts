import {
  clock,
  counted,
  killsText,
  moreLine,
  panelOf,
  ranked,
  type Folded,
  type Panel,
  type Ranked,
  type Row,
} from "../net/scoreboard.ts";
import { screenStyle } from "./screenKit.ts";
import { cssHue } from "./palette.ts";
// The scoreboard, held on its key and up by itself once a match is over: the score to win and the time left over one
// panel, each row with its rank, name, kills, deaths, K/D, score and ping. Play goes on under it: it takes no input.
// Laid out on the shared screen rules (screenKit).

/** Each part's height in --u as the board's CSS lays it out, with the gap above it: the title line, the score strip (its
 *  middle card the tallest), the panel's frame (top rule, heading, column heads), a row, the headline once over, the death
 *  line (`deathWrap`, its wait on a line of its own in a window under NARROW), the foot; `px` the borders and the small
 *  type's floor at small sizes. */
export const BOARD_U = {
  top: 2.45,
  score: 6.3,
  panel: 5.92,
  row: 1.81,
  result: 6.9,
  death: 7.9,
  deathWrap: 13.8,
  foot: 3.7,
  bottom: 1.6,
  px: 16,
} as const;
/** A window under this height (px) is short: the death line sits in the title bar. */
const SHORT = 700;
// The browser's own test of the window's height, so code and the styles agree at a fractional height (a zoomed page).
const SHORT_Q = `(max-height:${SHORT - 0.02}px)`;
/** A window under this width (px) is narrow: the death line's wait goes under the killer's name, and rows drop columns. */
export const NARROW = 750;
/** The board fades in and out, with the blur behind it, over this many ms. */
export const BOARD_FADE_MS = 120;
/** The least the board is scaled down to show every row before it folds any: its names stay about 10 px on a 600 px window. */
export const BOARD_MIN_K = 0.75;
// The blur behind the board is a layer of its own that fades by its radius: Chrome draws no backdrop filter on an
// element while its opacity fades. A blur of a few px barely shows where text at a tenth does, so the text waits for the
// blur's first quarter going in, and is gone that long before it going out.
const FADE: Keyframe[][] = [
  [{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }],
  [
    { backdropFilter: "blur(0px) saturate(1)" },
    { backdropFilter: "blur(6px) saturate(.8)", offset: 0.25 },
    { backdropFilter: "blur(10px) saturate(.7)" },
  ],
];

const CSS = `
.hf-scr.hf-sb{--u:calc((6px + .85vmin) * var(--k,1));-webkit-backdrop-filter:none;backdrop-filter:none}
.hf-sb-back{position:fixed;inset:0;z-index:29;display:none;pointer-events:none;-webkit-backdrop-filter:blur(10px) saturate(.7);backdrop-filter:blur(10px) saturate(.7)}.hf-sb-back.up{display:block}
.hf-sb{--w:min(96vw,max(89vh,calc(64 * var(--u))));--row:calc(1.75 * var(--u));--rgap:calc(.06 * var(--u));z-index:29;pointer-events:none}
.hf-sb.up{display:flex}
/* Centred past the room the death line hangs into while in play: short of room, the board moves up first */
.hf-sb::before,.hf-sb::after{content:'';flex:1 1 0}.hf-sb::before{margin-bottom:calc(-1 * var(--gap))}.hf-sb::after{margin-top:calc(-1 * var(--gap))}
.hf-sb.play::after{min-height:calc(${BOARD_U.death} * var(--u))}
@media (max-width:${NARROW - 0.02}px){.hf-sb.play::after{min-height:calc(${BOARD_U.deathWrap} * var(--u))}}
/* a short window keeps no room under the board: the death line sits in its top bar, one line; the gun gives way first,
   then the mode's name, the count and "Killed by" (draw), never the killer's name or the wait */
@media ${SHORT_Q}{.hf-sb.play::after{min-height:0}.hf-sb .scr-top>.death{padding:calc(.3 * var(--u)) calc(.8 * var(--u));margin-bottom:calc(.35 * var(--u))}.hf-sb .scr-top .death .who{flex-direction:row;align-items:baseline;gap:calc(.6 * var(--u))}.hf-sb .scr-top .death .who>bdi,.hf-sb .scr-top .death .who>strong,.hf-sb .scr-top .death>b{font-size:calc(1.35 * var(--u))}.hf-sb .scr-top>.death{flex:0 1 auto;min-width:0;margin-left:auto}.hf-sb .scr-top .death .who>*{white-space:nowrap;flex:none}.hf-sb .scr-top .death .who>em{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.hf-sb .scr-top>h2,.hf-sb .scr-top>.end{flex:none;white-space:nowrap}.hf-sb .scr-top>.end:first-child{margin-left:0;padding-left:calc(.4 * var(--u))}}
.hf-sb .result{display:flex;flex-direction:column;align-items:center;gap:calc(.5 * var(--u));color:var(--c)}
.hf-sb .result>b{font:700 calc(4.2 * var(--u))/1 BS,sans-serif;letter-spacing:.14em;text-transform:uppercase;text-shadow:0 .08em .5em rgba(0,0,0,.6)}
.hf-sb .result>span{font:600 calc(1.1 * var(--u))/1 BS,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#c3cad1}
.hf-sb .result bdi{color:#f2f4f6}
.hf-sb .win{--c:${cssHue("win")}}.hf-sb .level{--c:var(--acc)}
.hf-sb .cols{position:relative}.hf-sb .cols>.death{position:absolute;left:0;right:0;top:calc(100% + var(--gap))}
.hf-sb .death{display:flex;align-items:center;gap:calc(1.5 * var(--u));padding:calc(.75 * var(--u)) calc(1.4 * var(--u));background:rgba(46,14,14,.8);border:1px solid rgba(255,100,87,.22);border-left:calc(.3 * var(--u)) solid #eb483c}
.hf-sb .death .who{display:flex;flex-direction:column;gap:calc(.35 * var(--u));min-width:0}
.hf-sb .death small{font:600 var(--t-label)/1 BS,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#ff9d94}
.hf-sb .death .who>bdi,.hf-sb .death .who>strong{font:700 calc(2.3 * var(--u))/1.1 BS,sans-serif;color:#fff}
.hf-sb .death em{font-style:normal;color:#c3cad1;letter-spacing:.06em}
.hf-sb .death>b{margin-left:auto;font:700 calc(2.3 * var(--u))/1 BS,sans-serif;color:#fff;white-space:nowrap}
/* under the board the killer's name is never cut: on a narrow window the wait goes to a line under it */
.hf-sb .cols>.death{flex-wrap:wrap}.hf-sb .cols>.death .who{flex:none}
.hf-sb .score{display:grid;grid-template-columns:1fr auto 1fr;gap:var(--gap)}
.hf-sb .side{min-width:auto;background:none;border-color:transparent;position:relative;display:flex;align-items:center;gap:calc(.9 * var(--u));padding:calc(.5 * var(--u)) calc(1.1 * var(--u)) calc(.7 * var(--u));color:var(--c)}
.hf-sb .side.l{flex-direction:row-reverse}
.hf-sb .side>b{font:600 calc(2.7 * var(--u))/1 BS,sans-serif;color:#f2f4f6}
.hf-sb .side>span{display:flex;flex-direction:column;gap:calc(.3 * var(--u));min-width:0;font:600 max(calc(1.05 * var(--u)),calc(1.15 * var(--t-label)))/1 BS,sans-serif;letter-spacing:.16em;text-transform:uppercase}
.hf-sb .side.l>span{align-items:flex-end}
.hf-sb .side small{white-space:nowrap;font-size:var(--t-label);letter-spacing:.12em;color:var(--ink2)}
/* an empty line under a side's name keeps its height, so both names sit level either side of the clock */
.hf-sb .side small:empty::before{content:'\\a0'}
.hf-sb .side bdi{overflow:hidden;text-overflow:ellipsis;max-width:100%;letter-spacing:.04em;text-transform:none}
.hf-sb .side .bar{position:absolute;left:0;right:0;bottom:0;height:calc(.28 * var(--u));background:rgba(255,255,255,.08)}
.hf-sb .side .bar i{display:block;height:100%;background:var(--c)}
.hf-sb .side.l .bar i{margin-left:auto}
/* no room for both players' cards and the clock: the player's own goes (draw), their row says the same */
.hf-sb .score.tight{grid-template-columns:minmax(0,1fr) auto}.hf-sb .tight .side.l{display:none}.hf-sb .tight .mid{min-width:0;padding-left:calc(.3 * var(--u));padding-right:calc(.3 * var(--u))}
.hf-sb .tn{--c:#c3cad1}
.hf-sb .mid{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(.3 * var(--u));min-width:calc(11 * var(--u));padding:calc(.45 * var(--u)) calc(1.4 * var(--u));text-align:center}
.hf-sb .mid b{font:600 calc(2.1 * var(--u))/1 BS,sans-serif}
.hf-sb .mid small{font-size:var(--t-label);letter-spacing:.14em;text-transform:uppercase;color:var(--ink2)}
.hf-sb .cols{grid-template-columns:minmax(0,1fr)}
.hf-sb section.scr-panel{border-top:calc(.22 * var(--u)) solid var(--c);padding-top:calc(.3 * var(--u))}
.hf-sb h3.scr-head{color:var(--c);font-size:max(11px,calc(.95 * var(--u)))}
.hf-sb h3 .tot{margin-left:auto;font-size:var(--t-label);letter-spacing:.12em;color:var(--ink2)}
.hf-sb h3 .tot b{margin-right:.35em;font-size:1.55em;letter-spacing:.04em;color:#f2f4f6}
.hf-sb .row{display:grid;grid-template-columns:calc(2.2 * var(--u)) minmax(calc(17.4 * var(--u)),6fr) repeat(5,minmax(0,1fr));column-gap:calc(.6 * var(--u));align-items:center;height:var(--row);padding:0 calc(.7 * var(--u)) 0 calc(.3 * var(--u));border-left:2px solid transparent}
/* a narrow window: the name keeps its room; K/D and the score go */
@media (max-width:${NARROW - 0.02}px){.hf-sb .cols .row{grid-template-columns:calc(2.2 * var(--u)) minmax(calc(17.4 * var(--u)),6fr) repeat(2,minmax(0,1fr)) calc(3 * var(--u))}.hf-sb .cols .row>:nth-child(5),.hf-sb .cols .row>:nth-child(6){display:none}}
/* narrower still, the ping goes too: the counts need its room */
@media (max-width:340px){.hf-sb .cols .row{grid-template-columns:calc(2.2 * var(--u)) minmax(calc(17.4 * var(--u)),6fr) repeat(2,minmax(0,1fr))}.hf-sb .cols .row>.p,.hf-sb .cols .row.head>:last-child{display:none}.hf-sb .scr-top>.death{gap:calc(.5 * var(--u));padding-left:calc(.4 * var(--u));padding-right:calc(.4 * var(--u))}}
.hf-sb .row.head{height:calc(1.5 * var(--u));background:none;font:600 calc(1.15 * var(--u))/1 BS,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#b4bec8}
.hf-sb .row>:not(.nm){text-align:right}
/* letter spacing trails the last letter: pulled back so a heading's ink ends where its numbers' do */
.hf-sb .row.head>:not(.nm){margin-right:-.06em}
.hf-sb .rk{color:var(--ink2)}
.hf-sb .row.you{background:linear-gradient(90deg,rgba(220,171,85,.3),rgba(220,171,85,.1));border-left-color:var(--acc)}
.hf-sb .row.you .rk,.hf-sb .row.you bdi{color:#ffd98c}
.hf-sb .row.gone{opacity:.45}
.hf-sb .row.down{opacity:.72}
.hf-sb .tag.dead{color:#ff9d94;box-shadow:inset 0 0 0 1px color-mix(in srgb,${cssHue("kill")} 55%,transparent)}
.hf-sb .nm{display:flex;align-items:center;gap:calc(.45 * var(--u));min-width:0}
.hf-sb bdi{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre;font-weight:600}
/* the whole name, then the tags that fit after it: one that does not wraps to a second line, which the cell hides */
.hf-sb .row:not(.head) .nm{height:var(--row);flex-wrap:wrap;align-content:flex-start;overflow:hidden}.hf-sb .nm>bdi{flex:none;max-width:100%;line-height:var(--row)}
.hf-sb .made{opacity:.75}
.hf-sb .tag{flex:none;padding:calc(.2 * var(--u)) calc(.4 * var(--u));border-radius:2px;font:600 calc(.8 * var(--u))/1 BS,sans-serif;letter-spacing:.12em;color:#c9d0d6;box-shadow:inset 0 0 0 1px rgba(255,255,255,.28)}
/* the one who killed the player, while dead */
.hf-sb .row.killer{--k:${cssHue("kill")};border-left-color:var(--k);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--k) 60%,transparent);background:linear-gradient(90deg,color-mix(in srgb,var(--k) 28%,transparent),color-mix(in srgb,var(--k) 8%,transparent))!important}
.hf-sb .tag.kl{color:color-mix(in srgb,${cssHue("kill")} 55%,#fff);box-shadow:inset 0 0 0 1px color-mix(in srgb,${cssHue("kill")} 70%,transparent)}
.hf-sb .row:not(.head):not(.more){font-size:calc(1.15 * var(--u))}
.hf-sb .k{font-weight:600;font-size:calc(1.25 * var(--u))}
.hf-sb .d,.hf-sb .kd{color:#c3cad1}
.hf-sb .row>:not(.nm){font-variant-numeric:tabular-nums}
.hf-sb .p{color:#9fd8a4}.hf-sb .row.you .p{text-shadow:0 0 .3em rgba(0,0,0,.85),0 1px 1px rgba(0,0,0,.9)}.hf-sb .p.fair{color:#e7c66a}.hf-sb .p.poor{color:#ff8f84}.hf-sb .p.none{color:#7f8994}
.hf-sb .row.more{display:flex;padding:0 calc(1 * var(--u));color:#a3adb7;font-weight:500;background:rgba(255,255,255,.02)}
.hf-sb .empty{display:flex;align-items:center;justify-content:center;height:var(--row);margin-top:var(--rgap);color:#a3adb7;border:1px dashed rgba(255,255,255,.1);box-sizing:border-box}`;

/** While dead: how (`Killed by`, `Waiting`), the killer's name when one did it, the gun and the wait. */
export interface Death {
  how: string;
  by: { text: string; made: boolean } | null;
  gun: string;
  wait: string;
}
/** What the board shows. `secondsLeft` runs to the end, or once over to the next match. `death` while the player waits to
 *  come back, `killer` the id (`Row.who`) of the one who killed them, `down` the ids of those dead and due back. */
export interface BoardView {
  rows: Row[];
  over: boolean;
  secondsLeft: number;
  killLimit: number;
  death: Death | null;
  killer?: number | null;
  down?: readonly number[];
}

/** The board's last line once a match is over: the way back to the front door, past the next match starting by itself. */
export const OVER_FOOT = ["Next match starts by itself", "Esc opens the menu: settings, or leave the match"] as const;

/** A place as a word: 1st, 2nd, 11th. */
const ordinal = (n: number) =>
  `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
/** The local player's rank among those counted (`counted`), as the rank column gives it (shared when level on kills and
 *  deaths), `of` how many are counted, `tied` when another here shares the place; place 0 when the player is not on the
 *  board. */
interface Place {
  place: number;
  of: number;
  tied: boolean;
}
export function placeOf(rows: readonly Row[]): Place {
  const here = ranked(rows.filter(counted)),
    place = here.find((r) => r.you)?.rank ?? 0;
  return { place, of: here.length, tied: place > 0 && here.filter((r) => r.rank === place).length > 1 };
}
/** A place as the headline and the player's card both say it. */
export const placeText = (p: Place) =>
  !p.place ? "" : p.tied && p.place === 1 ? "Tied for 1st" : `${p.tied ? "Tied " : ""}${ordinal(p.place)} of ${p.of}`;
/** The headline once a match is over, by the winner the contract names, who may have left: "You won", or the player's place
 *  with the winner to name beside it. */
export function named(rows: readonly Row[], place: Place): { text: string; tone: string; winner: Row | null } {
  const winner = rows.find((r) => r.won);
  if (winner)
    return winner.you
      ? { text: "You won", tone: "win", winner: null }
      : { text: placeText(place) || "Final scores", tone: "level", winner };
  return { text: rows.some((r) => r.won === null) ? "Final scores" : "Nobody won", tone: "level", winner: null };
}

/** Rows the panel holds in a window `width` by `height` px (the unit 6 px + 0.85 vmin, times the board's scale `k`; the top
 *  margin 7% of the height at least), one at least: once over the headline and the foot, else the death line's room, kept
 *  while alive so dying refolds nothing. `short`: the window is short (SHORT). */
export function boardRows(width: number, height: number, over: boolean, short = height < SHORT, k = 1): number {
  const u = k * (6 + 0.0085 * Math.min(width, height)),
    b = BOARD_U;
  // Small type keeps its floor, so on a board this narrow (--w) the foot, or in play the clock's card, takes a second line.
  const wrap = Math.min(0.96 * width, Math.max(0.89 * height, 64 * u)) < (over ? 440 : 360) ? 16 : 0;
  const fixed =
    Math.max(2 * u, 0.07 * height) +
    b.px +
    wrap +
    u * (b.top + b.score + (over ? b.result + b.foot : short ? 0 : width < NARROW ? b.deathWrap : b.death) + b.bottom);
  let n = 1;
  while (fixed + (b.panel + (n + 1) * b.row) * u <= height) n++;
  return n;
}
/** The board's scale and the rows it then holds (boardRows, the same arguments): the largest scale, down to
 *  BOARD_MIN_K, that shows `need` rows, so nobody is folded away while scaling down shows them; else the floor's rows. */
function boardFit(
  width: number,
  height: number,
  over: boolean,
  short: boolean,
  need: number,
): { k: number; rows: number } {
  // A short window gets the death line's room back, but no larger scale than a window of SHORT: shrinking the window
  // across that height never grows the board.
  const top = short ? boardFit(width, SHORT, over, false, need).k : 1;
  for (let i = Math.round(top * 100); ; i--) {
    const k = Math.max(BOARD_MIN_K, i / 100),
      rows = boardRows(width, height, over, short, k);
    if (rows >= need || k === BOARD_MIN_K) return { k, rows };
  }
}

/** Kills for each death, a death at least, to one decimal. */
export const kd = (kills: number, deaths: number) => (kills / Math.max(deaths, 1)).toFixed(1);
/** A row's stats as the board and the summary both show them, each with its class and column head. */
export const statCells = (
  r: Pick<Row, "kills" | "deaths" | "score">,
): { cls: string; head: string; text: string }[] => [
  { cls: "k", head: "K", text: String(r.kills) },
  { cls: "d", head: "D", text: String(r.deaths) },
  { cls: "kd", head: "K/D", text: kd(r.kills, r.deaths) },
  { cls: "s", head: "Score", text: String(r.score) },
];
/** The heads of statCells' columns. */
export const statHeads = () => statCells({ kills: 0, deaths: 0, score: 0 }).map((c) => c.head);
/** A row's rank on the board and the summary alike. */
export const rankText = (l: Ranked) => (l.rank ? String(l.rank) : "–");

/** Ping's tone: under 60 ms good, under 120 fair, past that poor. */
const pingTone = (ms: number | null) => (ms === null ? "none" : ms < 60 ? "" : ms < 120 ? "fair" : "poor");

export function scoreBoard() {
  const h = (tag: string, cls = "", ...kids: (Node | string)[]) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...kids);
    return e;
  };
  screenStyle("hf-sb-css", CSS);
  const back = h("div", "hf-sb-back"),
    root = h("div", "hf-scr hf-sb");
  document.body.append(back, root);
  let shown = "",
    fade: Animation[] | null = null,
    fadeAt = 0,
    fadeUp = false;
  // The board's scale in this window and state: while it is up a joiner shrinks it when a row would
  // fold, and nothing grows it; the match ending or the next starting lays it out anew, so fits it again.
  let held: { k: number; at: string } | null = null;
  const shortQ = matchMedia(SHORT_Q);
  const name = (text: string, made: boolean) => h("bdi", made ? "made" : "", text);
  const line = (l: Ranked | Folded, killer: number | null, down: ReadonlySet<number>) => {
    if ("more" in l) return h("div", "scr-row row more", moreLine(l.more, l.left ?? 0, l.kills));
    const killed = killer !== null && l.who === killer && !l.you,
      dead = !l.gone && down.has(l.who),
      ping = l.gone ? null : l.ping;
    const nm = h(
      "span",
      "nm",
      name(l.name, l.made),
      ...(killed ? [h("span", "tag kl", "KILLER")] : []),
      ...(dead ? [h("span", "tag dead", "DEAD")] : []),
    );
    return h(
      "div",
      `scr-row row${l.you ? " you" : ""}${killed ? " killer" : ""}${l.gone ? " gone" : dead ? " down" : ""}`,
      h("span", "rk", rankText(l)),
      nm,
      ...statCells(l).map((c) => h("span", c.cls, c.text)),
      h("span", `p ${pingTone(ping)}`, ping === null ? "–" : String(ping)),
    );
  };
  const panel = (p: Panel, killer: number | null, down: ReadonlySet<number>) =>
    h(
      "section",
      "scr-panel tn",
      h("h3", "scr-head", "Players", h("span", "tot", h("b", "", String(p.kills)), p.kills === 1 ? "kill" : "kills")),
      h(
        "div",
        "tbl",
        h(
          "div",
          "row head",
          h("span", "rk", "#"),
          h("span", "nm", h("span", "", "Player")),
          ...statHeads().map((t) => h("span", "", t)),
          h("span", "", "Ping"),
        ),
        ...p.lines.map((l) => line(l, killer, down)),
      ),
    );
  // The kills by the clock in the middle: on the left card the number is its right end.
  const side = (label: string, sub: Node | string, n: number, limit: number, right: boolean) => {
    const bar = h("span", "bar", h("i"));
    (bar.firstChild as HTMLElement).style.width = `${limit ? Math.min(100, (100 * n) / limit) : 0}%`;
    return h(
      "div",
      `scr-panel side tn ${right ? "r" : "l"}`,
      h("b", "", String(n)),
      h("span", "", label, h("small", "", sub)),
      bar,
    );
  };
  const deathEl = (d: Death) =>
    h(
      "div",
      "death",
      h(
        "div",
        "who",
        ...(d.by ? [h("small", "", d.how), name(d.by.text, d.by.made)] : [h("strong", "", d.how)]),
        ...(d.gun ? [h("em", "", d.gun)] : []),
      ),
      ...(d.wait ? [h("b", "", d.wait)] : []),
    );
  const draw = (v: BoardView) => {
    root.classList.toggle("play", !v.over);
    const top = h("div", "scr-top", h("h2", "", v.over ? "Match over" : "All against all"));
    // Up only while its key is held in play, so the foot has nothing to say until the match is over.
    const hints = v.over
      ? [h("div", "scr-hints hints", h("span", "", OVER_FOOT[0]), h("span", "sep"), h("span", "", OVER_FOOT[1]))]
      : [];
    const rows = v.rows,
      here = rows.filter(counted),
      you = rows.find((r) => r.you),
      lead = here[0],
      place = placeOf(rows);
    const count = `${here.length} ${here.length === 1 ? "player" : "players"}`;
    top.append(h("span", "end", count));
    let banner: HTMLElement | null = null;
    if (v.over) {
      const r = named(rows, place);
      const sub: (Node | string)[] = r.winner
        ? [name(r.winner.name, r.winner.made), ` wins · ${killsText(r.winner.kills)}`]
        : lead
          ? [`${killsText(lead.kills)} · ${count}`]
          : [];
      banner = h("div", `result ${r.tone}`, h("b", "", r.text), h("span", "", ...sub));
    }
    // The death line hangs under the board, in room kept for it, so dying with the key held moves nothing; the killer's row stays out of the fold.
    const dead = v.over ? null : v.death,
      killer = dead ? (v.killer ?? null) : null,
      short = shortQ.matches;
    // The player's own row is dead while their death line is up, whatever the list says.
    const down = new Set(v.over ? [] : [...(v.down ?? []), ...(dead && you ? [you.who] : [])]);
    const need = Math.max(1, panelOf(rows, Infinity, killer).lines.length);
    const at = `${innerWidth}x${innerHeight}${short}${v.over}`;
    const best = boardFit(innerWidth, innerHeight, v.over, short, need).k,
      k = held?.at === at ? Math.min(held.k, best) : best;
    held = { k, at };
    root.style.setProperty("--k", String(k));
    const list = panelOf(rows, boardRows(innerWidth, innerHeight, v.over, short, k), killer);
    const goal = v.killLimit && v.killLimit < 0xffff ? `First to ${v.killLimit}` : "";
    const mid = h(
      "div",
      "scr-panel mid",
      h("b", "", clock(v.secondsLeft)),
      h("small", "", v.over ? "Next match" : goal ? `${goal} · time left` : "Time left"),
    );
    // The right card is the leader, the one tied with the player for first, or the runner-up when the player leads and is
    // not alone.
    const other = (lead?.you ? here[1] : undefined) ?? lead,
      label = place.tied && place.place === 1 ? "Tied" : other === lead ? "Leader" : "Runner-up";
    const score = h(
      "div",
      "score",
      side("You", placeText(place), you?.kills ?? 0, v.killLimit, false),
      mid,
      side(label, other ? name(other.name, other.made) : "", other?.kills ?? 0, v.killLimit, true),
    );
    const dying = dead ? deathEl(dead) : null;
    const cols = h("div", "scr-cols cols", panel(list, killer, down), ...(dying && !short ? [dying] : []));
    root.replaceChildren(top, ...(banner ? [banner] : []), score, cols, ...hints);
    if (dying && short) {
      top.append(dying);
      const over = () => [dying, dying.firstElementChild!].some((e) => e.scrollWidth > e.clientWidth);
      for (const part of ["em", "h2", ".end", "small"]) if (over()) top.querySelector(part)?.remove();
    }
    score.classList.toggle("tight", score.scrollWidth > score.clientWidth);
  };
  return {
    /** Up with `v`, or down for null, fading over BOARD_FADE_MS of `now` (ms; call it each frame). Redrawn only when what
     *  it shows changes (a scoreboard heard, a second, a resize).
     *  Over the summary (`summaryWas`, up the frame before) or the dead panel (`v.death`) it opens at once: it takes their
     *  place, and a fade would show the bare view between. */
    show(v: BoardView | null, now = performance.now(), summaryWas = false) {
      const cover = summaryWas || !!v?.death;
      if (!!v !== fadeUp) {
        // A fade turned midway runs back from where it had got to.
        const done = fade ? Math.min(1, (now - fadeAt) / BOARD_FADE_MS) : 1;
        if (v && !fadeUp) held = null;
        fadeUp = !!v;
        fadeAt = v && cover ? now - BOARD_FADE_MS : now - (1 - done) * BOARD_FADE_MS;
        if (fadeUp) {
          root.classList.add("up");
          back.classList.add("up");
          document.body.classList.add("hf-board-up");
        }
        for (const a of fade ?? []) a.cancel();
        fade = [root, back].map((e, i) =>
          e.animate(FADE[i], { duration: BOARD_FADE_MS, fill: "forwards", direction: fadeUp ? "normal" : "reverse" }),
        );
        for (const a of fade) a.pause();
      }
      if (fade) {
        const t = now - fadeAt;
        if (t < BOARD_FADE_MS) for (const a of fade) a.currentTime = t;
        else {
          for (const a of fade) a.cancel();
          fade = null;
          if (!fadeUp) {
            root.classList.remove("up");
            back.classList.remove("up");
            document.body.classList.remove("hf-board-up");
          }
        }
      }
      const key = v ? JSON.stringify([v, innerWidth, innerHeight, shortQ.matches]) : "";
      if (key === shown) return;
      shown = key;
      if (!v) return;
      draw(v);
    },
  };
}
