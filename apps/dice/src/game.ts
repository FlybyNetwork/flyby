// One player's game: their score lives on Stellar, and is lent to the session while they play.

import { clientOptions, engineAddress, type Flyby, gas, openRpc, randomSeed, readOptions, run, until } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { Address, Keypair } from "@stellar/stellar-sdk";
import { Dice, dice } from "./dice.ts";

const { play, roll, bank } = Dice.v0_1;
const { RollEvent } = dice.v0_1;

export class Game {
  delegation?: bigint;
  readonly user: string;
  #flyby;
  #player;
  #app;
  #home;
  #ready = false;

  constructor(
    flyby: Flyby,
    readonly contracts: { home: string; app: string },
    /** Of a throwaway test account, and of the player on the session. */
    keys: { stellar: Uint8Array; engine: Uint8Array },
  ) {
    const owner = Keypair.fromRawEd25519Seed(keys.stellar);
    this.#flyby = flyby;
    this.user = owner.publicKey();
    this.#player = flyby.wallet(keys.engine);
    this.#app = engineAddress(contracts.app);
    this.#home = new Home({ ...clientOptions(flyby.status.network, owner), contractId: contracts.home });
  }

  /** Lends the score to the session. */
  async start() {
    if (!this.#ready) {
      const exists = await openRpc(this.#flyby.status.network).getAccount(this.user).then(() => true, () => false);
      await this.#flyby.faucet(this.#player.account.address, exists ? undefined : this.user).catch((e) => {
        // One who was here before has what it takes, and may have a pot waiting.
        if (!exists) throw e;
        console.warn("No new funds:", e);
      });
      this.#ready = true;
    }
    // An earlier try may have worked without an answer, or been sent home.
    let id = (await this.#record())?.delegation;
    const isHome = async () => (await this.#record())?.delegation !== id;
    if (id === undefined || !(await this.#flyby.arrived(id, isHome))) {
      id = await this.#delegate();
      await this.#flyby.arrived(id);
    }
    this.delegation = id;
  }

  /** The game as it stands on the session, or nothing once it is on its way home. */
  async now() {
    if (this.delegation === undefined) return;
    return (await play.view({ client: this.#flyby.client, address: this.#app, args: this.#which })).value ?? undefined;
  }

  roll = () => run(this.#player, roll.invocation(this.#app, gas(), { ...this.#which, seed: randomSeed() }));
  bank = () => run(this.#player, bank.invocation(this.#app, gas(), this.#which));

  /** Calls back with each side this player's die lands on. */
  watch(landed: (face: number, pot: number) => void, show: (now: Awaited<ReturnType<Game["now"]>>) => void) {
    return this.#flyby.watch({
      contracts: [this.#app],
      read: () => this.now(),
      show,
      take: (events) => {
        let mine = false;
        for (const e of events) {
          const roll = RollEvent.decode(e);
          if (!roll || roll.topics.delegation !== this.delegation) continue;
          mine = true;
          landed(Number(roll.fields.face), Number(roll.fields.pot));
        }
        return mine;
      },
    });
  }

  /** Ends the loan. What was not banked is lost. */
  async bringHome() {
    if (await this.#record()) {
      await (await this.#home.request_undelegation({ user: this.user })).signAndSend();
      await until(1000, async () => !(await this.#record()));
    }
    this.delegation = undefined;
  }

  /** What Stellar holds: this player's score, and the ten best pots of all. */
  async onStellar() {
    // Read without the account, which may not exist yet.
    const home = new Home({ ...readOptions(this.#flyby.status.network), contractId: this.contracts.home });
    const [score, table] = await Promise.all([home.score({ user: this.user }), home.table()]);
    return { score: score.result.unwrap(), table: table.result };
  }

  async #delegate() {
    const tx = await this.#home.delegate({ user: this.user, player: this.#player.account.address });
    return (await tx.signAndSend()).result.unwrap();
  }

  #record() {
    return this.#flyby.record(this.contracts.home, new Address(this.user).toScVal().toXdr());
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("No game is open");
    return { delegation: this.delegation };
  }
}
