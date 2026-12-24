import { engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Account, type How } from "../../account.ts";
import { past } from "../../past.ts";
import { COLUMNS, XLM } from "./market.ts";
import { Tapline, tapline } from "./tapline.ts";
import { decodeTap } from "./taps.ts";

export const steps = (how: How) => [
  {
    test: "Make a test account on Stellar",
    wallet: "Find your account on Stellar's test network",
    passkey: "Make your passkey, and an account on Stellar that only it can spend from",
  }[how],
  "Deposit 100 test XLM" + { test: "", wallet: ", which you approve in your wallet", passkey: ", which you approve with your passkey" }[how],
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
    const read = (kind: typeof TapEvent | typeof SettleEvent, enough: (oldest: Seen, newest: Seen) => boolean) =>
      past<Seen>(
        client,
        [kind.filter({ addresses: [this.app], topics: { player: this.address } })],
        (e, block) => {
          const event = decodeTap(e);
          return event ? { event, block } : undefined;
        },
        (seen) => enough(seen.at(-1)!, seen[0]!),
      );
    // Two minutes back from the newest one, which may be for a column well ahead.
    const since = (newest: Seen) => newest.event.fields.column - 24n;
    const taps = await read(TapEvent, ({ event }, newest) => event.fields.column < since(newest) - BigInt(COLUMNS));
    const recent = taps.filter(({ event }) => event.fields.column >= since(taps[0]!)).reverse();
    // Read after the taps, so one settled meanwhile counts as settled.
    const settlements = recent.length ? await read(SettleEvent, ({ block }) => block < recent[0]!.block) : [];
    return [recent, settlements].map((seen) => seen.map(({ event }) => event));
  }

  protected override async inPlay() {
    const [taps, settlements] = await this.history();
    const square = (e: NonNullable<ReturnType<typeof decodeTap>>) => `${e.fields.column}/${e.fields.row}`;
    const settled = new Set(settlements!.map(square));
    return taps!.some((tap) => !settled.has(square(tap)));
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
