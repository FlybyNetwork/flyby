import { labelOf, short, spoken, SPOTS, toneOf, wins } from "./table.ts";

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

/** By spot: what everyone bet, and how much of it is this player's and how much the computers'. */
export interface Bets {
  all: readonly bigint[];
  mine: readonly bigint[];
  computers: readonly bigint[];
}

/** Lays the table into `grid`. A press on a spot goes to `take`; what it returns shows the chips, and the winners once there are any. */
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

  const put = (chip: HTMLElement, amount: bigint) => {
    const text = amount > 0n ? short(amount) : "";
    if (chip.textContent === text) return;
    chip.textContent = text;
    chip.hidden = !text;
    if (text && !isStill.matches) chip.animate({ scale: [1.6, 1], opacity: [0, 1] }, { duration: 180, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" });
  };
  return (bets: Bets, won?: number) => {
    spots.forEach(({ button, others, computers, mine }, spot) => {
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
