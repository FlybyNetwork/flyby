---
name: flyby
description: Build a Stellar contract whose state runs in a Flyby session, which makes a block about every 10 ms while in use, and settles back on Stellar. Use for trading, payments by the second, agents that spend, auctions, games or anything on Stellar that changes many times a second.
---

# Build on Flyby

Flyby is an unaudited prototype on Stellar testnet. Use test money only.

Read the whole file, not a summary: `curl -fsSL https://flyby.network/skill.md`

Your contract on Stellar locks a record, up to 4 KB of bytes, for a session: a fast chain of Thruput contracts that
makes a block about every 10 ms while people use it, on our server
(https://flyby.network/docs/concepts/#pace). `evidence/README.md` has the numbers, also for Thruput's release without our patches. The record changes in the session, is committed to
Stellar when the app asks, and is released at the end. An app is two contracts and a client. In code `delegate` locks, `undelegate` releases, and a `delegation` is the number of one lock.

A session runs the engine of Project Thruput, a preview that the Stellar Development Foundation introduced in October 2026.
Our public session runs Thruput's engine with our patches, for short blocks and many small calls on one machine. `npm start` fetches the same build if there is one for the system, and otherwise uses Thruput's release. Session contracts use Thruput's
Rust SDK, not Soroban's. It's new, so read https://www.thruput.network/llms.txt instead of relying on memory. Those docs can be ahead of
what Flyby uses: `thruput-sdk` 0.67.0 (https://docs.rs/thruput-sdk/0.67.0) and `thruput` 0.49.1.

## Start

Needs Node 22.18 or newer. To build contracts, and to start a session where there's no finished build of the engine (Linux on x86-64 with glibc 2.39, Macs with an Apple chip and macOS 26), also Rust with `rustup`. Work in a clone of the Flyby repository.
`npm start` runs a session on Stellar testnet, its page and eleven apps, until you stop it:

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start
```

In a second terminal, this takes one record and one token all the way through:

```sh
npm run example
```

- It's ready when it prints `Ctrl-C stops everything.` The gateway listens on `http://127.0.0.1:8787`.
- The first run downloads the engine. On a system without a build of ours it compiles Thruput's release for some minutes, and `CARGO_BUILD_JOBS=4 npm start` spares some cores.
- `npm start -- --network local` uses a private Stellar network in Docker, and only prices come from outside.
- All the apps want 8 GB of memory. For your own you need none of them: `npm start -- --apps site`.
- Ignore price source warnings.

To build contracts you need `stellar` 30 or newer. Check `stellar --version`, and `brew upgrade stellar-cli` an old one. On a Mac:

```sh
rustup target add wasm32v1-none
brew install stellar-cli
```

On Linux, in the repository's folder, take Stellar's ready-made one, without sudo. Ignore its hint about PATH:

```sh
rustup target add wasm32v1-none
curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"
```

Don't compile the Stellar tool with cargo unless you must: it takes over ten minutes.

Make an app. It starts as a working counter with a page. Run the second command again after you change a contract:

```sh
npm run new -- garden
npm run contracts -- garden
```

While `npm start` runs, this deploys it, serves http://127.0.0.1:5180 and goes on:

```sh
npm run dev -w @flyby/garden
```

The tests of its session contract are in `apps/garden/contract/tests`, and those of the Stellar one in `apps/garden/stellar/src/test.rs`:

```sh
(cd engine && cargo test -p garden)
(cd stellar && cargo test -p flyby-garden)
```

Without the repository, on our public session instead of `npm start`: `npx --allow-remote=root https://flyby.network/flyby-sdk.tgz garden` makes a
project with the same folders and commands. Then `cd garden`, `npm run setup` once, `npm run contracts` and `npm run dev`.
It starts as the counter only.

Or start from a template, tests included, with `npm run new -- garden --from <name>`:

- `predict`: bets on the price of bitcoin, up or down for ten seconds, against a bank in the contract
- `stream`: pay by the second, to a Stellar account
- `budget`: a program that spends money within a limit and an end time
- `auction`: anyone opens one, others bid in secret, a timer ends it, and Stellar keeps the result
- `dice`: random values, with scores kept on Stellar

[What each does](https://flyby.network/docs/templates/). The counter is in `stellar/counter/src/lib.rs`,
`engine/counter/src/lib.rs` (for the session) and `examples/counter.ts` (the client).

The counter's record is defined once, in `apps/garden/stellar/src/record.rs` (the templates of `--from` have their own encoding). Both contracts compile that file, and `record!` gives it `to_state` and
`from_state` with the same bytes on both sides. Fields: whole numbers from `u32` to `i128`, `bool`, `Address`, `BytesN<32>` or another record.
768 bytes at most, or it doesn't build. Put rules that need no storage there too. To add a field, change this file only, then build the contracts.
A contract upgraded in place can't read rows stored with the old fields: give the new record a storage key of its own, and make it from the old one where missing.

If the user has a Soroban contract, follow https://flyby.network/docs/from-soroban/ and `apps/offer`.

Exact signatures are in `stellar/hub/src/lib.rs`, `stellar/sdk/src/lib.rs`,
`engine/sdk/src/lib.rs`, `sdk/src/flyby.ts`, `sdk/src/engine.ts`, `sdk/src/stellar.ts`.

## On Stellar

Lock a record. This returns the delegation:

```rust
hub.delegate(&app, &key, &state, &operator, &engine_app, &data);
```

The hub calls this at the release. Check the caller:

```rust
pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes)
```

Better, have Stellar hold the session to your app's rules. Lock with `hub.delegate_checked(…)`, which takes the same arguments, and write:

```rust
pub fn flyby_check(env: Env, key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error>
```

The hub calls it before each commit and the release. If it fails, panics or is missing, nothing of that commit counts. Every honest state has
to pass, also the last one. Don't call the hub from it. It checks only the rules you write down, not that the session worked right.

- Don't let your contract change a locked record.
- If the operator goes quiet, call `request_undelegation`, wait 720 ledgers (about an hour), and `rollback` gives you the
  last committed state. Users take out their tokens by themselves about a day after asking. In your session contract, call the
  token's `hold_for` wherever a user's part of what it holds changes, or that part stays in the hub.
- Stellar archives a contract nobody renews. Call `env.storage().instance().extend_ttl(…)` in the functions people use, as the
  counter does, and run `node deploy.ts` again every week, which renews it from outside. After about 30 days without either it's
  archived, and commits wait until somebody pays for a call to it. Never call it in `flyby_check`, `flyby_action`,
  `flyby_undelegate` or anything they call: the operator pays 1 XLM for a commit at most, a renewal costs more, and then no
  commit of your app gets through. The templates auction, budget, predict and stream still have such a line there, and so do
  apps started from the counter before it was changed. It costs nothing while it's renewed from outside. In your copy, keep the
  line for what users call and split the helper as the counter does: its `only_hub` is for what the hub calls. What you store
  for each user isn't renewed by any of this: if those entries are large, call `extend_ttl` on them too when the user lends the
  record.
- In tests, use `flyby_hub::testutils::TestHub`: the real hub, with an operator whose `commit` signs as a session would.

## On the session

State is in fields of the contract, such as `Map<u64, Balance>`: `.at(&key).get()`, `.at_mut(&key).increase(n)`, and
`decrease`, which undoes the call if it would go below zero. All types: https://docs.rs/thruput-sdk/0.67.0 (`storage`).

Implement `FlybyApp`:

- `flyby_receive(delegation, app, key, state, data)` takes a locked record in. Check that the caller is the port and
  `app` is your own contract on Stellar, as anyone can lock a record for any contract. Don't call the port from here.
- `flyby_release(delegation)`: check that the caller is the port's operator, or whoever you allow. Delete the record
  here and call the port's `release` with its last state.

Then call the port:

- `commit(delegation, state)` saves.
- `release(delegation, state)` saves and releases.
- `act(delegation, contract, data)` calls a Stellar contract with the commit.

Calls in one block all see the state from before it:

- For what is only added to, use a `Balance` and `increase`, or `Sums<Count>` for a whole record of `u32` and `u64`. Any number of those fit in one block.
- To change a value you've read, use `set_exclusive` or `delete_exclusive`. Of two such calls, one waits for a
  later block and sees what the other did.
- A commit only reads. Take the record exclusively in the same call, or what is added in that block isn't in it.
- Use plain `set` only if the old value doesn't matter. Two calls that `set` the same value both succeed, so if both
  read 4 and `set` 5, one is lost without an error. If the values differ, one waits for a later block.
- Keep players' state apart, such as in a `Map` by player, and nobody waits.
- In a test nobody waits: two such calls in one block fail. Call `next_block` between them.

A function answers with 1,024 bytes at most, a few of them for the length. Split a larger state.

A page hears of a change only through an event: `#[derive(Event)]` on a struct, `log_event(&…)` where the
state changes, and its name in `#[contract(emits(…))]`. The counter has none; `apps/dice/contract/src/lib.rs` does.

### Shared records

For matches, polls or rooms that anyone may open, have your Stellar contract number them, and lock each with its number
as the key. Pass what the session needs, such as how long it runs, in `data`. `apps/auction` does all of this, down to
the timer that ends it. If you need no bids or money, start from the counter and copy how that does it.

For one board that all share, use a fixed key, such as `b"room"`, and have whoever deploys the app lock it, at first and
after each release. `apps/predict` does: its `deploy.ts` locks it with `join`, and `lends` says how it comes home, which
`--stop` and `--replace` need. `apps/outgrow` is a whole game on one, with money in it.

`get_caller()` says who plays, by a key the page makes with `flyby.wallet`. Keys are free, so one person can be many players.

### Built in

- Timers: `schedule`, every 50 ms or slower. `flyby_tick` may call the port, to commit or release. A dropped timer
  still reads as set, so let any call do overdue work and schedule again. [More](https://flyby.network/docs/timers/)
- Random values: `request`, with a seed from the player and a tag of their own. The operator knows the value once you
  ask, so close the bets first. If players share a value, the operator can also work it out early and steer it with a
  last bet of its own.
- For money use a sealed number, which nobody knows early: `request_sealed` with the hash of each player's secret, or
  `request_ledger` for a number that many share. Set a time limit with `take_back`.
  [More](https://flyby.network/docs/random/sealed/)
- Prices: `quote` and `range`, for BTC/USD and XLM/USD
- Tokens: `exit` to cash out. Without a trustline for the token, or with less than 1 XLM for an account that doesn't exist, the
  payment waits until the account can take it. The client's `withdraw` checks for the trustline first, but not for the 1 XLM.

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

Read the session, without a key:

```ts
const { value } = await Counter.v0_1.count.view({ client: flyby.client, address: engineAddress(app), args: { delegation } });
```

Whole numbers of the session contract are `bigint` here, `u32` and `i32` too, and an empty `Option` is `null`. In the
Stellar contract's client those two are `number`, and an empty `Option` is `undefined`.

After a lock, `await flyby.arrived(delegation)` before the first call. Another visitor gets the number of the lock from
`(await flyby.record(home, key))?.delegation`, with the key's bytes. It's nothing once the record is released.

Read what Stellar holds, without a signature:

```ts
import { Client as Home } from "@flyby/sdk/bindings/stellar/garden/index.js";
import { readOptions } from "@flyby/sdk";

const onStellar = new Home({ ...readOptions(flyby.status.network), contractId: home });
const count = (await onStellar.count({ user })).result.unwrap(); // throws what the contract refused with
```

- Keep a page up to date with `flyby.watch({ contracts, read, show })`, which reads again after each event of your
  contracts. Call its `again()` after your own calls.
- Read addresses from `flyby.status`; never write them into the code.
- If a record may be on another session, `await findSession(flyby.status, app, key)` opens the one that holds it.

## Mistakes to avoid

- Don't take `blockMs` in `/status` as a measurement. It's the target or, if `onDemand` is true, the least time between
  two blocks. `block` has to keep rising while calls come and for five seconds after. Then it rises
  by about ten a second, and by 1 to 2 after five idle minutes.
- Open with `{ background: true }` in a program that runs all day, or it keeps the session awake. But never trade or bet
  that way: at rest the market maker's offers and Tapline's squares are gone, and only a call without it brings them back.
- With nobody there, prices come once a second, also for a contract's timers. Check a price's `at` before you use it.
- A commit may be skipped once there's a newer one. Send whole state, not differences.
- An action runs once or not at all, and never before its record's commit. It's dropped if Stellar can't run it, your
  contract refuses it, or a later one ran first. Don't keep the only copy of a fact in one.
- `rollback` covers records, not tokens. Deposits need the operator's signature to leave.
- Users have to trust the operator, as there are no fraud proofs. Say so on your page.

## More

[Docs](https://flyby.network/docs/), [your first app](https://flyby.network/docs/first-app/),
[security](https://flyby.network/security/), [explorer](https://flyby.network/explorer/),
[changelog](https://flyby.network/docs/changelog/): read it before you update a copy, as anything can still change
