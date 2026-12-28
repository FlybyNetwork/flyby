// The chips of a player on one round, in the order they went down, so that Undo takes the last one back. What the table says
// of the player's bets corrects them: after a call without an answer, or if another tab played too.

export interface Chip {
  spot: number;
  amount: bigint;
  /** The table has not said yet whether it lies there. */
  isUnsure: boolean;
}

export class Chips {
  private round = -1;
  private chips: Chip[] = [];
  private place: string;
  /** Whether this page has read the round, so that what it finds now is new. */
  private isKnown = false;

  constructor(place: string) {
    this.place = place;
    const [round, chips] = JSON.parse(localStorage.getItem(place) ?? "[]");
    if (!chips) return;
    this.round = round;
    this.chips = chips.map(([spot, amount, isUnsure]: [number, string, boolean]) => ({ spot, amount: BigInt(amount), isUnsure }));
  }

  /** Kept for after a reload, too. */
  private keep() {
    localStorage.setItem(this.place, JSON.stringify([this.round, this.chips.map(({ spot, amount, isUnsure }) => [spot, String(amount), isUnsure])]));
  }

  /** Back as well: a device's clock that runs ahead is only put right by the first price. */
  private turnTo(round: number) {
    if (round !== this.round) [this.round, this.chips, this.isKnown] = [round, [], false];
  }

  /** A chip on its way to the table. */
  put(round: number, spot: number, amount: bigint) {
    const chip: Chip = { spot, amount, isUnsure: true };
    this.turnTo(round);
    this.chips.push(chip);
    this.keep();
    return chip;
  }

  is(chip: Chip, how: "down" | "gone" | "unsure") {
    if (how === "gone") this.chips = this.chips.filter((one) => one !== chip);
    else chip.isUnsure = how === "unsure";
    this.keep();
  }

  /** The one that Undo takes. None while the table has not said what became of the last. */
  last(round: number) {
    const chip = round === this.round ? this.chips.at(-1) : undefined;
    return chip?.isUnsure ? undefined : chip;
  }

  /** `mine` is what the table has of the player on each spot, read while no call was out. */
  read(round: number, mine: readonly bigint[]) {
    this.turnTo(round);
    const left = [...mine];
    const lies = ({ spot, amount }: Chip) => left[spot]! >= amount && ((left[spot]! -= amount), true);
    const [sure, unsure] = [this.chips.filter((chip) => !chip.isUnsure), this.chips.filter((chip) => chip.isUnsure)];
    const known = new Set([...sure.filter(lies), ...unsure.filter(lies)]);
    const kept = this.chips.filter((chip) => known.has(chip));
    // What is there beyond that came from another page, or from this one before it was loaded again. All of it on one spot counts as one chip.
    const others = left.flatMap((amount, spot) => (amount ? [{ spot, amount, isUnsure: false }] : []));
    this.chips = this.isKnown ? [...kept, ...others] : [...others, ...kept];
    this.isKnown = true;
    for (const chip of this.chips) chip.isUnsure = false;
    this.keep();
  }
}
