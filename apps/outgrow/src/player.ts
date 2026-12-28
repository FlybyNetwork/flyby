import { engineAddress, type Flyby, run, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { calls, endOf, keptOf, methods, owedTo } from "./game.ts";
import type { Held } from "./life.ts";
import { STAKE, type Wish } from "./rules.ts";

/** Test XLM to begin with. */
export const START = 100;

export class Player extends Account {
  readonly name = toBase58(this.address);
  /** Whether they are in the arena, or wait to be. */
  isIn = () => false;

  constructor(flyby: Flyby, app: string) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(app), { name: "outgrow", start: BigInt(START) * TOKEN, least: BigInt(STAKE), spends: [token] });
  }

  protected override async inPlay() {
    return this.isIn() || (await this.owed()) > 0n;
  }

  enter = (seat: number) => this.call(calls.enter(this.app, seat), methods.enter);

  /** Beside whatever else goes on, as many at a time as there are. A lost one matters little: the next says it all again. */
  steer = (life: Held, call: number, wish: Wish) => run(this.wallet, calls.steer(this.app, life, call, wish), methods.steer, 3000);
  /** What was last said for a seat, from whatever page. */
  keptOf = (seat: number) => keptOf(this.flyby, this.app, seat);
  /** How their last life ended. */
  end = () => endOf(this.flyby, this.app, this.address);

  /** What a refused payment left with the contract. */
  owed = () => owedTo(this.flyby, this.app, this.address);
  /** Gets it, if a step has not paid it meanwhile. */
  collect = () => this.call(calls.collect(this.app, this.address), methods.collect).catch((e) => {
    if ((e as Error).message !== "NothingOwed") throw e;
  });
  /** Gets out of an arena that has stopped, and is paid at once. */
  leave = () => this.call(calls.leave(this.app), methods.leave);
  wake = () => run(this.wallet, calls.wake(this.app), methods.wake, 3000);
}
