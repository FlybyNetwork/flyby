import { engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { COLUMNS, XLM } from "./market.ts";
import { Tapline, tapline } from "./tapline.ts";
import { decodeTap } from "./taps.ts";

export const steps = (wallet: boolean) => [
  wallet ? "Find your account on Stellar's test network" : "Make a test account on Stellar",
  wallet ? "Approve a deposit of 100 test XLM in your wallet" : "Deposit 100 test XLM",
  "Wait for it to reach the game",
  "Let the game take your stakes, up to 100,000 test XLM",
];

export class Player extends Account {
  constructor(flyby: Flyby, app: ContractAddress) {
    const spends = [engineAddress(flyby.status.tokens[0]!.engine)];
    super(flyby, app, { name: "tapline", start: 100n * XLM, spends });
  }

  /** This player's latest taps, oldest first, and what became of them. */
  async history() {
    const { TapEvent, SettleEvent } = tapline.v0_1;
    const { client } = this.flyby;
    type Seen = { event: NonNullable<ReturnType<typeof decodeTap>>; block: bigint };
    const read = async (kind: typeof TapEvent | typeof SettleEvent, enough: (oldest: Seen, newest: Seen) => boolean) => {
      const filters = [kind.filter({ addresses: [this.app], topics: { player: this.address } })];
      const start = { order: "descending", anchor: { kind: "atEnd" } } as const;
      const seen: Seen[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
          cursor ? { filters, cursor } : { filters, start },
        );
        for (const { event, blockHeight } of page.events) {
          const decoded = decodeTap(event);
          if (decoded) seen.push({ event: decoded, block: blockHeight });
        }
        cursor = page.nextCursor;
      } while (!(seen.length && enough(seen.at(-1)!, seen[0]!)) && cursor);
      return seen;
    };
    // Two minutes back from the newest one, which may be for a column well ahead.
    let since: bigint | undefined;
    const taps = await read(TapEvent, ({ event }, newest) => {
      since = newest.event.fields.column - 24n;
      return event.fields.column < since - BigInt(COLUMNS);
    });
    const recent = taps.filter(({ event }) => event.fields.column >= since!).reverse();
    // Read after the taps, so one settled meanwhile counts as settled.
    const settlements = recent.length ? await read(SettleEvent, ({ block }) => block < recent[0]!.block) : [];
    return [recent, settlements].map((seen) => seen.map(({ event }) => event));
  }

  tap(column: number, row: number, stake: bigint, least: bigint) {
    const args = { column: BigInt(column), row: BigInt(row), stake, least };
    const { tap } = Tapline.v0_1;
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, tap.invocation(this.app, gas(), args), tap);
      this.changed(receipt.blockHeight);
    });
  }
}
