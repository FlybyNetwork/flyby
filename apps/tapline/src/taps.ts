import { DOLLAR } from "./market.ts";
import { tapline } from "./tapline.ts";

/** A tap, that it counts, or its result, with the block that it's from; any other event is null. */
export function decodeTap(event: { topics: Uint8Array[]; data: Uint8Array }, block: bigint | number) {
  const { TapEvent, LandEvent, SettleEvent } = tapline.v0_1;
  const told = TapEvent.decode(event) ?? LandEvent.decode(event) ?? SettleEvent.decode(event);
  return told && { ...told, block: BigInt(block) };
}

/** What a player has on a square that is not over, in dollars. */
export interface Square {
  column: number;
  row: number;
  stake: number;
  payout: number;
  /** Not decided yet. */
  waiting: number;
  /** The blocks of its last tap and of the last one that came back, or 0. */
  tapped: bigint;
  back: bigint;
}

export type Event = NonNullable<ReturnType<typeof decodeTap>>;

/** What a player's squares have, by all events of these columns, oldest first within each kind. */
export function squaresOf(events: Event[]) {
  const squares = new Map<string, Square & { isOver: boolean }>();
  for (const event of events) {
    const { column, row } = event.fields;
    const key = `${column}/${row}`;
    const square = squares.get(key) ?? { column: Number(column), row: Number(row), stake: 0, payout: 0, waiting: 0, tapped: 0n, back: 0n, isOver: false };
    squares.set(key, square);
    const stake = Number(event.fields.stake) / Number(DOLLAR);
    if (event.name === "TapEvent") {
      square.waiting += stake;
      square.tapped = event.block > square.tapped ? event.block : square.tapped;
    } else if (event.name === "SettleEvent" && event.fields.counted) square.isOver = true;
    else if (event.name === "SettleEvent") {
      square.waiting -= stake;
      square.back = event.block > square.back ? event.block : square.back;
    }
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
