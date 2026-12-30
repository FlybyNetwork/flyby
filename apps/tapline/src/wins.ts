import type { Event } from "./taps.ts";

type Settled = Extract<Event, { name: "SettleEvent" }>;

const TOLD = "tapline-told";
/** More squares than anyone wins between a win on one board and the next look back at it from the other. */
const MOST = 2000;

/** Tells of wins and returned stakes that no square on this page shows: each once, whichever board or tab tells it, and only when someone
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
  // A square ends once, and before that the stakes of any number of taps on it may come back.
  const keyOf = (board: string, { fields, block }: Settled) => `${board}/${fields.column}/${fields.row}${fields.counted ? "" : `/${block}`}`;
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
    /** With all of a block at once. */
    add(board: string, events: Event[]) {
      const sums = new Map<string, bigint>();
      for (const event of events) if (event.name === "SettleEvent" && event.fields.paid) {
        const key = keyOf(board, event);
        sums.set(key, (sums.get(key) ?? 0n) + event.fields.paid);
      }
      for (const [key, paid] of sums) waiting.set(key, paid);
      show();
    },
    /** A stake that came back just now, heard once. Others of its square and block may follow. */
    back(board: string, event: Settled) {
      const key = keyOf(board, event);
      waiting.set(key, (waiting.get(key) ?? 0n) + event.fields.paid);
      show();
    },
    /** The square itself shows it, to whoever looks. */
    shown(board: string, event: Settled) {
      if (isSeen()) keep([keyOf(board, event)]);
    },
  };
}
