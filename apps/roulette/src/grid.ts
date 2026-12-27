import { type Bets, labelOf, short, spoken, SPOTS, toneOf, wins } from "./table.ts";

/** Where a spot is on the table: lying on a wide page, standing on a phone. As `grid-area`: row, column, and how far. */
export function places(spot: number): { wide: string; tall: string } {
  if (spot === 0) return { wide: "1 / 1 / 4 / 2", tall: "1 / 3 / 2 / 6" };
  const area = (row: number, column: number, rows = 1, columns = 1) => `${row} / ${column} / ${row + rows} / ${column + columns}`;
  if (spot <= 36) {
    const [street, column] = [Math.floor((spot - 1) / 3), (spot - 1) % 3];
    return { wide: area(3 - column, street + 2), tall: area(street + 2, column + 3) };
  }
  // Low, even, red, black, odd, high: as on any table.
  if (spot <= 42) {
    const at = [2, 3, 4, 1, 0, 5][spot - 37]!;
    return { wide: area(5, 2 + 2 * at, 1, 2), tall: area(2 + 2 * at, 1, 2) };
  }
  if (spot <= 45) return { wide: area(4, 2 + 4 * (spot - 43), 1, 4), tall: area(2 + 4 * (spot - 43), 2, 4) };
  return { wide: area(3 - (spot - 46), 14), tall: area(14, 3 + spot - 46) };
}

const ARROWS: Record<string, [row: number, column: number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

/** The spot next to this one, the way an arrow key points, as the table lies or stands. Itself at the edge. */
export function nextTo(spot: number, key: string, way: "wide" | "tall") {
  const [down, right] = ARROWS[key]!;
  const lies = (spot: number) => places(spot)[way].split(" / ").map(Number) as [row: number, column: number, toRow: number, toColumn: number];
  const from = lies(spot);
  // How far a spot begins beyond the edge of this one, and how far its middle is off to the side.
  const [near, far, side] = down ? [0, 2, 1] as const : [1, 3, 0] as const;
  const middle = (one: number[]) => (one[side]! + one[side + 2]!) / 2;
  // Of two that lie as near, the one to the left or above.
  let best = { spot, gap: Infinity, off: Infinity, at: Infinity };
  for (let other = 0; other < SPOTS; other++) {
    const to = lies(other);
    const gap = down + right > 0 ? to[near] - from[far] : from[near] - to[far];
    if (gap < 0 || to[side] >= from[side + 2]! || to[side + 2]! <= from[side]) continue;
    const off = Math.abs(middle(to) - middle(from));
    const at = to[side];
    if ((gap - best.gap || off - best.off || at - best.at) < 0) best = { spot: other, gap, off, at };
  }
  return best.spot;
}

/** The spots that a letter goes to, one after the other. */
const LETTERS: Record<string, number[]> = { r: [37], b: [38], o: [39], e: [40], l: [41], h: [42], d: [43, 44, 45], c: [46, 47, 48] };
/** Digits typed this soon after each other make one number. */
const TYPING_MS = 700;

/** Lays the table into `grid`. A press on a spot goes to `take`; what it returns shows the chips, and the winners once there are any.
 * For the keyboard it is one stop: arrow keys move, a number or a letter goes there, and Enter bets, as on any button. */
export function layTable(grid: HTMLElement, take: (spot: number) => void) {
  const isStill = matchMedia("(prefers-reduced-motion: reduce)");
  const spots = Array.from({ length: SPOTS }, (_, spot) => {
    const button = document.createElement("button");
    const { wide, tall } = places(spot);
    button.type = "button";
    button.className = spot <= 36 ? toneOf(spot) : ["red", "black"][spot - 37] ?? "side";
    button.style.setProperty("--wide", wide);
    button.style.setProperty("--tall", tall);
    const name = Object.assign(document.createElement("span"), { textContent: labelOf(spot) });
    const chip = (whose: string) => Object.assign(document.createElement("i"), { className: `${whose} chip`, hidden: true });
    const [others, computers, mine] = [chip("others"), chip("computers"), chip("mine")];
    button.append(name, others, computers, mine);
    button.onclick = () => take(spot);
    return { button, others, computers, mine };
  });
  grid.append(...spots.map(({ button }) => button));

  // As in style.css: a phone on its side has it lying, too.
  const isTall = matchMedia("(max-width: 39.99rem), (max-width: 64rem) and (min-height: 30.01rem)");
  const stop = (at: number) => spots.forEach(({ button }, spot) => (button.tabIndex = spot === at ? 0 : -1));
  stop(37);
  let typed = { text: "", at: 0 };
  function keyed(at: number, key: string) {
    if (key in ARROWS) return nextTo(at, key, isTall.matches ? "tall" : "wide");
    if (/^\d$/.test(key)) {
      const now = performance.now();
      const text = now - typed.at < TYPING_MS && Number(typed.text + key) <= 36 ? typed.text + key : key;
      typed = { text, at: now };
      return Number(text);
    }
    const those = LETTERS[key.toLowerCase()];
    return those?.[(those.indexOf(at) + 1) % those.length];
  }
  grid.addEventListener("focusin", (e) => stop(spots.findIndex(({ button }) => button === e.target)));
  grid.addEventListener("keydown", (e) => {
    // With a key held it is the browser's.
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const to = keyed(spots.findIndex(({ button }) => button === e.target), e.key);
    if (to === undefined) return;
    e.preventDefault();
    spots[to]!.button.focus();
  });

  const put = (chip: HTMLElement, amount: bigint) => {
    const text = amount > 0n ? short(amount) : "";
    if (chip.textContent === text) return;
    chip.textContent = text;
    chip.hidden = !text;
    if (text && !isStill.matches) chip.animate({ scale: [1.6, 1], opacity: [0, 1] }, { duration: 180, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" });
  };
  return (bets: Bets, asked: readonly bigint[], won?: number) => {
    spots.forEach(({ button, others, computers, mine }, spot) => {
      mine.classList.toggle("asked", asked[spot]! > 0n);
      const [bet, theirs] = [bets.mine[spot]!, bets.computers[spot]!];
      put(mine, bet);
      put(computers, theirs);
      put(others, bets.all[spot]! - bet - theirs);
      const isWon = won !== undefined && wins(spot, won);
      button.classList.toggle("won", isWon);
      button.classList.toggle("over", won !== undefined && !isWon);
      const name = `Bet on ${spoken(spot)}${bet ? `, $${short(bet)} of yours on it` : ""}`;
      if (button.ariaLabel !== name) button.ariaLabel = name;
    });
  };
}
