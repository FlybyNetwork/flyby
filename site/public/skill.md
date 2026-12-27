---
name: flyby
description: Build a Stellar contract whose state runs in a Flyby session, which aims for a block every 10 ms while in use, and settles back on Stellar. Use for games, live markets or anything on Stellar that has to react faster than a ledger.
---

# Build on Flyby

Flyby is an unaudited prototype on Stellar testnet. Use test money only.

Read this file in full: a summary leaves out what makes a build work. `curl -fsSL https://flyby.network/skill.md`

A contract on Stellar hands a record, up to 4 KB of bytes, to a session. A session is
a fast chain that runs Thruput contracts and aims for a block every 10 ms. The
record changes there, is committed to Stellar when the app asks, and goes home when
the app is done. An app is two contracts and a client.

## Start

Needs Node 22.18 or newer, and Rust with `rustup`, which fetches the pinned version by itself. From the root of the Flyby repository:

```sh
npm start          # a session on Stellar testnet, its page and ten apps. Goes on until you stop it
npm run example    # in a second terminal: one record and one token, all the way through
```

It is ready when it prints `Ctrl-C stops everything.` The first time it compiles the session engine, which takes
some minutes on every core; `CARGO_BUILD_JOBS=4 npm start` leaves room for other work. The gateway
listens on `http://127.0.0.1:8787`. `npm start -- --network local` does the same on a private Stellar network in
Docker, and only its prices then come from outside your machine. A warning about a price source needs nothing from you.

Building contracts needs two more tools:

```sh
rustup target add wasm32v1-none
brew install stellar-cli         # 30 or newer: check `stellar --version`, and `brew upgrade stellar-cli` an old one
                                 # without Homebrew: https://developers.stellar.org/docs/tools/cli
```

Do not compile the Stellar tool with cargo unless you must, as that alone takes over ten minutes.

Now make an app of your own. It starts out as a working counter, with both contracts, their deployment and a page:

```sh
npm run new -- garden
npm run contracts -- garden      # again after you change a contract
npm run dev -w @flyby/garden     # while `npm start` runs: deploys it, serves http://127.0.0.1:5180 and goes on
(cd engine && cargo test -p garden)            # tests of its contract on the session: apps/garden/contract/tests
(cd stellar && cargo test -p flyby-garden)     # and of the one on Stellar: apps/garden/stellar/src/test.rs
```

Or start from something closer to your idea, tests included:

- `npm run new -- garden --from dice`: a dice game on random values, with each player's score kept on Stellar
- `npm run new -- garden --from auction`: sealed bids that nobody sees until the end
- `npm run new -- garden --from predict`: rounds on the price of bitcoin, where winners take what the other side matched
- `npm run new -- garden --from budget`: a program that spends money by itself, within a limit and an end time
- `npm run new -- garden --from stream`: pay that builds up by the second, sent to a Stellar account at any moment

[What each one does](https://flyby.network/docs/templates/). The counter itself is also in the repository:

- `stellar/counter/src/lib.rs`: the contract on Stellar
- `engine/counter/src/lib.rs`: the contract on the session
- `examples/counter.ts`: the client

Read the source for exact signatures: `stellar/hub/src/lib.rs`, `stellar/sdk/src/lib.rs`,
`engine/sdk/src/lib.rs`, `sdk/src/flyby.ts`, `sdk/src/engine.ts`, `sdk/src/stellar.ts`.

## On Stellar

Hand a record over. The hub returns the delegation's number:

```rust
hub.delegate(&app, &key, &state, &operator, &engine_app, &data);
```

Take it back. Check that the hub called:

```rust
pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes)
```

While a record is away, your contract must refuse to change it.
If the operator goes quiet: `request_undelegation`, wait 720 ledgers (about an hour),
then `rollback` gives you the last committed state.

To test it, `flyby_hub::testutils::TestHub` is the real hub with an operator whose `commit` signs what a session would.

Stellar archives a contract nobody renews. Call `env.storage().instance().extend_ttl(…)` in
the functions people use, as the counter does.

## On the session

State is in fields of the contract, such as `Map<u64, Balance>`: `.at(&key).get()`, `.at_mut(&key).increase(n)`, and
`decrease`, which undoes the call where it would go below zero. All types: https://docs.rs/thruput-sdk (`storage`).

Implement `FlybyApp`:

- `flyby_receive(delegation, app, key, state, data)`: check that the caller is the port
  and that `app` is your own contract on Stellar. Anyone can delegate a record to any
  contract. The port cannot be called from here.
- `flyby_release(delegation)`: check that the caller is the port's operator, or whoever
  you allow. Delete the record here and call the port's `release` with its last state.

Then call the port: `commit(delegation, state)` saves and carries on,
`release(delegation, state)` saves and sends the record home, and
`act(delegation, contract, data)` asks for a Stellar contract to be called with the commit.

Calls of one block run side by side, and each sees the state from before that block. So:

- To count, use a `Balance` and `increase`: any number of those fit in one block, and all count.
- To read a value and then change it, write it with `set_exclusive`, or `delete_exclusive`. Of two such calls one waits
  for a later block by itself, and then sees what the other did.
- Plain `set` is only for what does not depend on the value from before. When two calls read 4 and both `set` 5, both
  succeed, and one of the two is lost without an error.
- Keep apart what different players change, such as in a `Map` by player, and nobody waits for anybody.
- In a test nobody waits: two such calls in one block fail there. Call `next_block` between them.

A function answers with 1,024 bytes at most, a few of them for the length. Give a larger state in parts.

A page hears of a change only if your contract logs an event: `#[derive(Event)]` on a struct, `log_event(&…)` where the
state changes, and its name in `#[contract(emits(…))]`. The counter has none; `apps/dice/contract/src/lib.rs` does.

### One record that everybody changes

A board, a match or a garden has no player who owns it. Give it a fixed key, such as `b"room"`, and let whoever
deploys the app hand it over, once when you deploy and again after it came home. On the session, `get_caller()` says who
plays: a page makes a key with `flyby.wallet`, and nobody signs up. A key costs nothing, so one person can be many
players. Start from `--from predict`, whose market is such a record: its `deploy.ts` hands it over (`join`), and only
if it is not away already (`joined`). `apps/overgrow` is a whole game on one.

### Also there

- Timers: `schedule`, every 50 ms or slower. One that was dropped still reads as set, so let any call that finds its
  work overdue do it and schedule again. [More](https://flyby.network/docs/timers/)
- Random values: `request`, with a seed from the player and a tag of their own. The operator knows the value as soon as
  you ask for it, so take no more bets from then on. Where players share a value, the operator can also work it out
  early and steer it with a last bet of its own: say so on your page, or give each player a value of their own.
- Prices: `quote` and `range`, for BTC/USD and XLM/USD
- Tokens: `exit` to cash out

## Client

```ts
import { clientOptions, engineAddress, gas, openFlyby, run } from "@flyby/sdk";

const flyby = await openFlyby("http://127.0.0.1:8787");
const player = flyby.wallet(crypto.getRandomValues(new Uint8Array(32)));
await flyby.faucet(player.account.address); // test networks only
// `Counter` comes from src/garden.ts, which the build writes; `app` and `home` are in public/app.json, which `dev` writes.
const call = Counter.v0_1.increment.invocation(engineAddress(app), gas(), { delegation });
await run(player, call);                    // signs, sends, waits
```

Every whole number of the contract on the session is a `bigint` here, `u32` and `i32` too. In the client of the one on
Stellar, `u32` and `i32` are a `number`.

To show what Stellar holds, nobody has to sign:

```ts
import { Client as Home } from "@flyby/sdk/bindings/stellar/garden/index.js";
import { readOptions } from "@flyby/sdk";

const onStellar = new Home({ ...readOptions(flyby.status.network), contractId: home });
const count = (await onStellar.count({ user })).result.unwrap(); // throws what the contract refused with
```

To keep a page up to date, use `flyby.watch({ contracts, read, show })` and call its `again()`
after your own calls. It reads again after each event that your contracts log, never overlaps reads and retries failed ones.

Read addresses from `flyby.status`; never write them into the code. When a record may be on
another session, `await findSession(flyby.status, app, key)` asks Stellar and opens the one that holds it.

## Mistakes to avoid

- Do not treat `blockMs` in `/status` as a measurement. It is the target or, where `onDemand`
  is true, the least time between two blocks, as a call does not wait for the next one. Work out the
  pace from how fast `block` rises: about 100 a second while calls come and for five seconds after (fewer while a council is behind), then about ten, and 2 after five idle minutes.
- A programme that runs all day should open with `{ background: true }`, so it does not
  keep the session awake.
- Commits may be skipped once there is a newer one. Send whole state, not differences.
- An action runs once or not at all, and never before its record's commit. It is dropped
  when Stellar cannot run it, your contract refuses it, or a later one ran first. Do not keep the only copy of a fact in one.
- The way out covers records, not tokens. Deposits need the operator's signature to leave.
- The operator is trusted. There are no fraud proofs. Say so to your users.

## More

- [Docs](https://flyby.network/docs/): interfaces, limits and errors
- [Your first app](https://flyby.network/docs/first-app/): add a rule, a test and a button to a new app
- [What you trust](https://flyby.network/security/)
- [Explorer](https://flyby.network/explorer/): events read from Stellar
