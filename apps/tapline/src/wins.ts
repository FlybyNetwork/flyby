import type { decodeTap } from "./taps.ts";

type Event = ReturnType<typeof decodeTap>;

const TOLD = "tapline-told";
/** More squares than one player can have in what is read back, which is the two minutes before their last tap. */
const MOST = 600;

/** Tells of wins that no square on this page shows: each once, whichever board or tab tells it, and only when someone
 * looks. `say` gets several at once as one sum. */
export function missedWins(
  store: Pick<Storage, "getItem" | "setItem">,
  say: (sum: { paid: bigint; squares: number }) => void,
  isSeen: () => boolean,
  now = () => performance.now(),
) {
  const waiting = new Map<string, bigint>();
  let last = { paid: 0n, squares: 0, at: -Infinity };
  const told = (): string[] => JSON.parse(store.getItem(TOLD) ?? "[]");
  const keep = (keys: Iterable<string>) => store.setItem(TOLD, JSON.stringify([...told(), ...keys].slice(-MOST)));
  const keyOf = (board: string, event: NonNullable<Event>) => `${board}/${event.fields.column}/${event.fields.row}`;
  const show = () => {
    if (!isSeen()) return;
    for (const key of told()) waiting.delete(key);
    if (!waiting.size) return;
    // Several within moments replace each other's words, so the last names them all.
    let { paid, squares } = now() - last.at < 3000 ? last : { paid: 0n, squares: 0 };
    for (const one of waiting.values()) [paid, squares] = [paid + one, squares + 1];
    last = { paid, squares, at: now() };
    keep(waiting.keys());
    waiting.clear();
    say(last);
  };
  return {
    show,
    add(board: string, events: Event[]) {
      for (const event of events) if (event?.name === "SettleEvent" && event.fields.paid) waiting.set(keyOf(board, event), event.fields.paid);
      show();
    },
    /** The square itself shows it, to whoever looks. */
    shown(board: string, event: NonNullable<Event>) {
      if (isSeen()) keep([keyOf(board, event)]);
    },
  };
}
