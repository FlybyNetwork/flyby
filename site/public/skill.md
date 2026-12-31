---
name: flyby
description: Build a Stellar contract whose state runs in a Flyby session, which makes a block about every 10 ms while in use, on our server, and settles back on Stellar. Use for trading, payments by the second, agents that spend, auctions, games or anything on Stellar that changes many times a second.
---

# Build on Flyby

Flyby is an unaudited prototype on Stellar testnet. Use test money only.

Read the whole file, not a summary: `curl -fsSL https://flyby.network/skill.md`
Asked to build something? Go through [Start](#start) from top to bottom.

Your contract on Stellar locks a record, up to 4 KB of bytes, for a session: a fast chain of Thruput contracts that
makes a block about every 10 ms while people use it, on our server
(https://flyby.network/docs/concepts/#pace). The record changes in the session, is committed to
Stellar when the app asks, and is released at the end. An app is two contracts and a client. In code `delegate` locks, `undelegate` releases, and a `delegation` is the number of one lock.

A session runs the engine of Project Thruput, a preview that the Stellar Development Foundation introduced in October 2026.
Our public session runs Thruput's engine with our patches, for short blocks and many small calls on one machine. Session contracts use Thruput's
Rust SDK, not Soroban's. It's new, so read https://www.thruput.network/llms.txt instead of relying on memory. Those docs can be ahead of
what Flyby uses: `thruput-sdk` 0.67.0 (https://docs.rs/thruput-sdk/0.67.0) and `thruput` 0.49.1.

## Start

The way for everybody is a project of the user's own on our public session. Nothing of Flyby runs on their computer but the compiler and the page,
and they need no account, key or wallet. Everything below is yours to do: don't send the user a list.

### 1. Look at the computer

Before you install anything, check the system and chip (`uname -sm`), the free disk (`df -h "$HOME"`) and the memory (`free -h`, on a Mac `sysctl -n hw.memsize`).

- Disk: 10 GB free. The tools and the project take about 5 GB, and the first build some more for a while. With less, tell the user and stop before you install.
- Memory: 2 GB for the build were enough with 2 processor threads. It used up to 1.4 GB, and with more threads it uses more. If less than 4 GB is free, put `CARGO_BUILD_JOBS=2` before `npm run setup` and `npm run contracts`.
- Short of disk later: `rm -rf engine/target stellar/target` in the project frees about 600 MB, and the next build takes longer.

Then see what's there already, and install only what's missing:

- Node 22.18 or newer: `node --version`
- Rust 1.96 or newer, with `rustup`: `rustup --version` and `cargo --version`. An older one: `rustup update stable`
- `rustup target list --installed` has `wasm32v1-none`
- The `stellar` tool, 30 or newer: `stellar --version`. Leave an older one alone, drop the `stellar` line in step 2, and give the project its own after `npm run setup`:
  `curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"`
- A C compiler: `cc --version`. On a Mac ask `xcode-select -p` instead, as `cc` opens a window if there's none.

### 2. Install what's missing

First the C compiler, as only that needs the user. Ask for just that, in one sentence:

- Mac: run `xcode-select --install`, and ask the user to press Install in the window that opens.
- Ubuntu or Debian: `sudo apt update && sudo apt install -y build-essential curl git libdbus-1-3`. Show the user this line and run it only after a yes. If sudo wants a password, the user runs it in their own terminal.
- Other Linux on x86-64: a C compiler, `curl`, `git` and libdbus from its own package manager, in the same way. We've only tried Ubuntu.

The rest is the same on every Mac and Linux, goes into the user's home folder and needs no password. Node:

```sh
at=https://nodejs.org/dist/latest-v24.x
file=$(curl -fsSL $at/SHASUMS256.txt | grep -o "node-v.*-$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/').tar.gz")
mkdir -p "$HOME/.local/node" && curl -fsSL "$at/$file" | tar -xz -C "$HOME/.local/node" --strip-components 1
```

Rust, its part for Stellar, and Stellar's tool, ready-made. Compiling that tool takes over ten minutes:

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
"$HOME/.cargo/bin/rustup" target add wasm32v1-none
curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$HOME/.cargo/bin"
```

Put this before your commands if each starts in a new shell. If you installed Node, add it to the user's `~/.zprofile` (Mac) or `~/.profile` (Linux) too, and say so:

```sh
export PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH"
```

- **Mac with an Intel chip:** the same lines. We built a new project on one with macOS 12. Don't take `stellar` from Homebrew, which would compile it. The tests of the session contract don't build there.
- **Windows:** everything goes inside Ubuntu in WSL, Node and the project too. `wsl --list --quiet` shows whether it's there. If not, ask the user to run `wsl --install` in PowerShell as administrator, restart if it says so, open Ubuntu and choose a name and password there. From PowerShell, run commands as `wsl -d Ubuntu -- bash -lc 'cd ~ && …'`, with the lines for Ubuntu. Work in `~`, not under `/mnt/c`. If `command -v node` starts with `/mnt/`, that's Windows's: install one inside. We build in Ubuntu under WSL all the time, but haven't tried `wsl --install` on a new Windows, nor its browser: try http://localhost:5180 there.
- **Linux on ARM:** not tried. Stellar and Thruput have builds for it, so the lines for Ubuntu may work.

Never ask for a password, key or other secret, and never turn off a protection of the computer.

### 3. Make the project

The name is the app's:

```sh
npx --yes --allow-remote=root https://flyby.network/flyby-sdk.tgz garden
cd garden
npm run setup
npm run contracts
npm run dev
```

It starts as a working counter. On 4 threads (2 cores) of an AMD Ryzen 7 9850X3D with 8 GB of memory, `setup` took 10 seconds and `contracts` 34. Where our compiler doesn't run, `setup` builds Thruput's own. All of it, with everything from step 2 but Node, then took 4 minutes on 4 threads there, 5½ on 2 threads with 2 GB, and 7 on a busy Mac ([each step](https://github.com/FlybyNetwork/flyby/blob/main/evidence/new-computer.txt)). Run `setup` and `contracts` in the background with their output in a file,
and look at it now and then. `dev` deploys the app and then goes on serving the page, so it stays in the background.

It worked if `setup` ends with `Done`, `contracts` with `Built`, and `dev` prints `Contracts: C…` and `Local: http://127.0.0.1:5180/`, or another port if that one is taken. Ignore npm's warnings about `allow-remote`.

- `rust-src` or `library/Cargo.lock` is missing: `rustup toolchain uninstall nightly-2026-07-01; rustup toolchain install nightly-2026-07-01 --component rust-src --target riscv32im-unknown-none-elf`
- `linker cc not found`: the C compiler is missing.
- A build is killed, or ends without an error of its own: too little memory. Put `CARGO_BUILD_JOBS=1` before it.
- `cargo test` stops at `valid_indices_.size()`: your container may only use processor cores with high numbers. Give it those from 0, as in `--cpuset-cpus 0-1`.
- `This folder is part of another npm project`: a folder above is an npm workspace. Go to one outside it.
- `Too many faucet requests`: everybody behind your internet connection shares one allowance of test tokens. On our public session it gives up to 19 times 20 tokens at once, fewer the fuller the session is, and then 20 about every 48 minutes.
  The first `dev` takes 20, and later ones 20 for about every second time that they deploy changed contracts, or once your app has stored a megabyte or so. Have your page ask for 6 for each player, as `fund` in `apps/storage.ts` does: there's enough for up to 130 at once, or half of that if 20 at a time took all they can, and then for one about every 7 minutes, or fewer while 20 at a time go on being taken. Past it, wait as many minutes as it says: `npm run dev` always asks for 20. If the message says that a request for 6 can still go through, that's for your page's own `flyby.faucet` call.
- The session doesn't answer: look at https://session.flyby.network/status, and try again later.

### 4. Build what the user wants

The app is in `apps/garden`: `stellar/src` (the contract on Stellar), `contract/src` (the one on the session), `src` (the page) and `deploy.ts`.
Change it, run `npm run contracts` again after a change to a contract, and start `npm run dev` again, which deploys what changed.
Before you try the page, run `npm run check`: it finds, for example, a `number` where the session contract takes a `bigint`. If the page says to check your connection, the cause is often something else: read the browser's console.
Never catch an error without `console.warn(e)`. For what people see, `whyNot(e, { NotAllowed: "…" })` from `apps/why.ts` does that too and knows our errors. Put your contract's in by name, which an error has if you gave `run` the method. If something doesn't arrive: https://flyby.network/docs/troubleshooting/

Take out the counter's functions that your app doesn't use. With `increment` in both contracts, and `roll` and `count_every` on the session, a user can add to their own total without your page, on Stellar even without a session. The tests are still the counter's, so change them with the contracts:

```sh
(cd engine && cargo test -p garden)
(cd stellar && cargo test -p flyby-garden)
```

Everything else named below is in the repository. Your first build left a copy to read in `~/.cargo/git/checkouts/flyby-*/*`, and it's at https://github.com/FlybyNetwork/flyby.
Read the app in it that is closest to what you make, [each explained](https://flyby.network/docs/templates/):

- `budget`: a program that spends money within a limit and an end time
- `stream`: pay by the second, to a Stellar account
- `auction`: anyone opens one, others bid in secret, a timer ends it, and Stellar keeps the result
- `predict`: bets on the price of bitcoin, up or down for ten seconds, against a bank in the contract
- `dice`: random values, with scores kept on Stellar
- `board`: one board that all visitors share, with rounds that a timer ends and saves

At the end tell the user the address of the page, what you built, how to start it again (`npm run dev` in the project), and that it's test money on testnet. If they want it on GitHub, push it with git: an upload in the browser doesn't go by `.gitignore`, and `.env` and `data` hold keys. To let others use it: https://flyby.network/docs/online/
If it goes online, tell the user what keeps it there: the first line of that page again a few days after the first deploy and then every week, without `--replace`, or Stellar archives the contract. While many people use it, more often, as the contract pays for what it stores. And when we clear the public session, all three lines and a new upload. An app made from `predict`, `budget`, `dice` or `auction` also has a program that has to run all the time, or `predict` takes no bets and `budget` sells nothing: https://flyby.network/docs/online/#programs

### A session of your own

Only if the user asks for one, or changes Flyby itself. Check first: 8 GB of free memory, well over 10 GB of free disk, 6 processor threads, and Linux on x86-64 with glibc 2.39 or a Mac with an Apple chip and macOS 26,
the systems we have a finished engine for. If one is missing, say so in one sentence and stay on the public session.

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start -- --apps site
```

It's ready when it prints `Ctrl-C stops everything.` Its address is http://127.0.0.1:8787. `npm start` alone also starts our eleven apps. In a second terminal `npm run new -- garden --from dice` makes an app from one of the six above, and without `--from` a counter. Then `npm run contracts -- garden` and `npm run dev -w @flyby/garden`.

## Records

The counter's record is defined once, in `apps/garden/stellar/src/record.rs`, and the board's likewise (the other five apps above have their own encoding). Both contracts compile that file, and `record!` gives it `to_state` and
`from_state` with the same bytes on both sides. Fields: whole numbers from `u32` to `i128`, `bool`, `Address`, `BytesN<32>` or another record.
768 bytes at most, or it doesn't build. Put rules that need no storage there too. To add a field, change this file only, then build the contracts. On Stellar, the counter's `flyby_check` looks at `total` only, so a new field that may not go down needs its own rule there.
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

The hub calls it before each commit or release that changes the record. If it fails, panics or is missing, nothing of that commit counts. Every honest state has
to pass, also the last one. Don't call the hub from it. It checks only the rules you write down, not that the session worked right.

- Don't let your contract change a locked record.
- If the operator goes quiet, call `request_undelegation`, wait 720 ledgers (about an hour), and `rollback` gives you the
  last committed state. The pages of `budget` and `stream` have buttons for that, which need only Stellar (`apps/out.ts`). Users with their key file take out their tokens about a day after asking. In your session contract, call the
  token's `hold_for` wherever a user's part of what it holds changes, or that part stays in the hub.
- Stellar archives a contract nobody renews. Call `env.storage().instance().extend_ttl(…)` in the functions people use, as the
  counter does, and run `node deploy.ts` again every week, which renews it from outside. For an app that's online that is the first line of
  https://flyby.network/docs/online/ without `--replace`, as the plain command only renews the one in `data/dev`. Without either it's archived
  after 30 days, or after about 7 if it was never renewed, and commits wait until somebody pays for a call to it. Never call it in `flyby_check`, `flyby_action`,
  `flyby_undelegate` or anything they call: the operator refuses a commit whose resources cost over 1 XLM (its bid of up to
  0.1 XLM for a place in the ledger comes on top), a renewal costs more, and then no commit of your app gets through. The templates auction,
  budget, predict and stream still have such a line there, and so do apps started from the counter before it was changed. It costs nothing while it's renewed from outside. In your copy, keep the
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

For one board that all share, copy [`apps/board`](https://github.com/FlybyNetwork/flyby/tree/main/apps/board), which does all that is said here. It has a fixed key, and whoever deploys the app locks it: in its
`deploy.ts`, `join` locks it, and `lends` names its key and the two functions of your Stellar contract that bring it home, `close` (asks for the release) and `rollback` (if the session is gone). `--stop` and `--replace` need them. Once the record was released, also by your own contract, `node deploy.ts` locks it again only with `--go-on`. `apps/outgrow` is a whole game on one, with money in it.

- Anybody can call what you don't restrict. A commit takes the record for itself, and other calls wait for a later block. So refuse one that comes within a few seconds of the last, by `get_block_timepoint()`, which counts nanoseconds, but never one from your own timer. What it refused still has to be saved, also if nobody calls again: a timer in the contract does that, as in `apps/board`.
- End a round in the contract, with a timer as `apps/board` does. Pages would all send that call at once, or none would if nobody has one open. Pass the round's number with each call, so a late one doesn't count in the next round. More calls land between the one that decides a round and the timer, so have each check whether it's decided, or they can still change the winner.
- What a call reads after it has added may lack what others added in the same block. So don't log the new total in an event: let the page read it.
- The number of the lock is a new one after each release. Ask `flyby.record(home, key)` for it once and keep it, as that goes to Stellar and takes time. Read the session with a function that gives `null` when the record isn't there, like the counter's `record`: its `count` gives 0 then, and your page couldn't tell. On `null` drop the number, wait three seconds, ask again and read with what it gives, over and over until you get a record. A new number shows on Stellar before its record is on the session.

`get_caller()` says who plays, by a key the page makes with `flyby.wallet`. Keys are free, so one person can be many players. If a balance can be refilled for free, don't rank players by it: take their best round. A match against a bot doesn't belong on the board that all share: play it in the page alone, as `apps/predict/src/practice.ts` does.

### Built in

- Timers: `schedule`, every 50 ms or slower. `flyby_tick` may call the port, to commit or release. A dropped timer
  still reads as set, so let any call do overdue work and schedule again. [More](https://flyby.network/docs/timers/)
- Random values: `request`, with a seed from the player and a tag of their own. The operator knows the value once you
  ask, so close the bets first. If the record is released while a draw is open, first put its stake back into the record, or it's lost. If players share a value, the operator can also work it out early and steer it with a
  last bet of its own.
- For money use a sealed number, which nobody knows early: `request_sealed` with the hash of each player's secret, or
  `request_ledger` for a number that many share. Set a time limit with `take_back`.
  [More](https://flyby.network/docs/random/sealed/)
- Prices: `quote` and `range`, for BTC/USD and XLM/USD
- Tokens: `exit` to withdraw. Without a trustline for the token, with one that its issuer has frozen, or with less than 1 XLM for an
  account that doesn't exist, the payment waits until the account can take it. The client's `withdraw` checks for a missing or
  frozen trustline first, but not for the 1 XLM.

## Client

```ts
import { clientOptions, engineAddress, gas, openFlyby, run } from "@flyby/sdk";

const flyby = await openFlyby("https://session.flyby.network");
const player = flyby.wallet(crypto.getRandomValues(new Uint8Array(32)));
await flyby.faucet(player.account.address, undefined, 6); // tokens for storage, on test networks only
// `Counter` comes from src/garden.ts, which the build writes; `app` and `home` are in public/app.json, which `dev` writes.
const call = Counter.v0_1.increment.invocation(engineAddress(app), gas(), { delegation });
await run(player, call, Counter.v0_1.increment); // signs, sends, waits; with the method, a refusal has its name
```

Keep those 32 bytes in `localStorage`, as `keysFor` in `apps/lent.ts` does. With a new key at each visit, a player takes tokens from the faucet every time and can't get back to what was theirs.
If the faucet fails, let the player's next click ask again, with `fund` in `apps/storage.ts`, which looks at the balance first. A page that keeps the failed promise fails until it's reloaded.

To have a key act for the user's Stellar account without a lock, use `flyby.allowKey` and give your contract the `keys` that `initialize` in `deploy.ts` gets (https://flyby.network/docs/keys/#own-account). It lasts a day unless you say how many seconds. After that the contract finds no account, so have the page ask for a new signature.

One key may have many calls under way, so a page needn't wait for one answer before the next call: 50 at once all ran. They may run
in any order. For all players behind one internet connection together, about 100 fit at once.

To show a tap at once in a number that others change too, add it on the page, and take it off once a view's `stateBlockHeight` has reached the `receipt.blockHeight` that `run` gave you. If you take it off when the call answers, the number can jump.

Read the session, without a key:

```ts
const { value } = await Counter.v0_1.count.view({ client: flyby.client, address: engineAddress(app), args: { delegation } });
```

Whole numbers of the session contract are `bigint` here, `u32` and `i32` too, and an empty `Option` is `null`. In the
Stellar contract's client those two are `number`, and an empty `Option` is `undefined`.

After a lock of your own, `await flyby.arrived(delegation)` before the first call. Another visitor gets the number of the lock from
`(await flyby.record(home, key))?.delegation`, with the key's bytes, and reads with it as under [Shared records](#shared-records). `arrived` alone would
wait 90 seconds for one that is on its way home: `stillThere` in `apps/lent.ts` has both.

Read what Stellar holds, without a signature:

```ts
import { Client as Home } from "@flyby/sdk/bindings/stellar/garden/index.js";
import { readOptions } from "@flyby/sdk";

const onStellar = new Home({ ...readOptions(flyby.status.network), contractId: home });
const count = (await onStellar.count({ user })).result.unwrap(); // throws what the contract refused with
```

`clientOptions` with a new key is for calls that it signs, as in the starter's `src/trip.ts`. Until its account is on Stellar, every read with it fails with
`Account not found`. So what a new visitor sees, such as a table of scores, needs `readOptions`.

- Keep a page up to date with `flyby.watch({ contracts, read, show })`, which reads again after each event of your
  contracts. Call its `again()` after your own calls. An event comes seconds before Stellar has the commit. If the page also shows a number from Stellar, read that again until it has the new round.
- Read addresses from `flyby.status`; never write them into the code.
- After a new deploy, a page that's open would go on with the old contracts. So keep the starter's `whenMoved`, from [`apps/moved.ts`](https://github.com/FlybyNetwork/flyby/blob/main/apps/moved.ts), which reloads it once `/app.json` names another `app`.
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
- `rollback` covers records, not tokens. Deposits need the operator's signature to leave. If the session has a council, enough of its members have to sign too.
- Users have to trust the operator, as there are no fraud proofs. Say so on your page.
- Call it a Flyby session on your page. The public one runs Thruput's engine with our patches, on our server. Don't show 10 ms as a live figure, but how long the visitor's own last call took, and don't promise that calls sent together land in one block. The block comes with each event and read, so don't ask `/status` for it on a timer.
- Say “saved” only once your own contract on Stellar has it. Read it there until its total has reached what the player had on screen. If the value can also go down, count the saves or rounds in the record and wait until it has reached that number. A newer save can replace one that waits, so don't wait for exactly yours. A read like the counter's `record` on Stellar gives the last committed state, and the final one after a release. To wait, use `until` from `@flyby/sdk`: `await until(3000, async () => …)` asks every three seconds until you return true, and throws after 90 seconds. Say then that it isn't confirmed yet. Leave the buttons on all the while, as the session goes on at once.

## More

[Docs](https://flyby.network/docs/), [your first app](https://flyby.network/docs/first-app/),
[security](https://flyby.network/security/), [explorer](https://flyby.network/explorer/),
[changelog](https://flyby.network/docs/changelog/): read it before you update a copy, as anything can still change
