import { DOLLAR } from "./market.ts";
import { tapline } from "./tapline.ts";

/** A tap, that it counts, or its result; any other event is null. */
export function decodeTap(event: { topics: Uint8Array[]; data: Uint8Array }) {
  const { TapEvent, LandEvent, SettleEvent } = tapline.v0_1;
  return TapEvent.decode(event) ?? LandEvent.decode(event) ?? SettleEvent.decode(event);
}

/** What a player has on a square that is not over, in dollars. */
export interface Square {
  column: number;
  row: number;
  stake: number;
  payout: number;
  /** Not decided yet. */
  waiting: number;
}

type Event = NonNullable<ReturnType<typeof decodeTap>>;

/** What a player's squares have, by all events of these columns, oldest first within each kind. */
export function squaresOf(events: Event[]) {
  const squares = new Map<string, Square & { isOver: boolean }>();
  for (const event of events) {
    const { column, row } = event.fields;
    const key = `${column}/${row}`;
    const square = squares.get(key) ?? { column: Number(column), row: Number(row), stake: 0, payout: 0, waiting: 0, isOver: false };
    squares.set(key, square);
    const stake = Number(event.fields.stake) / Number(DOLLAR);
    if (event.name === "TapEvent") square.waiting += stake;
    else if (event.name === "SettleEvent") event.fields.counted ? (square.isOver = true) : (square.waiting -= stake);
    else if (stake > square.stake) {
      square.waiting -= stake - square.stake;
      Object.assign(square, { stake, payout: Number(event.fields.payout) / Number(DOLLAR) });
    }
  }
  return [...squares.values()].flatMap(({ isOver, ...square }) => {
    const waiting = Math.max(0, Math.round(square.waiting * 1000) / 1000);
    return isOver || !(square.stake || waiting) ? [] : [{ ...square, waiting }];
  });
}
