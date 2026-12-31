# Contributing

Bug reports, ideas and changes are welcome, also small ones such as a sentence in the docs that isn't clear.

- **A bug or an idea:** [open an issue](https://github.com/FlybyNetwork/flyby/issues/new/choose).
- **A hole that could cost somebody something:** don't open an issue. [SECURITY.md](SECURITY.md) says how to report it.
- **A small change:** send a pull request straight away.
- **A larger one:** open an issue first, so that we agree on it before you write it. That goes for everything that changes the hub, what a contract
  stores, or how the gateway and the contracts talk to each other: a hub can't be upgraded, and sessions that run have to go on.

An app of your own doesn't have to be in this repository. [One command](https://flyby.network/docs/quickstart/#your-own-project) makes a project for it.

## Set up

You need Node 22.18 or newer. For contracts you also need Rust and the `stellar` and `thruput` tools:
[these lines](https://flyby.network/docs/first-app/#tools) install Rust and `stellar`, and `npm run contracts` tells you how to get `thruput`.

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm ci
npm run test:quick
```

The last one takes about six minutes and needs no engine, no Docker and no keys. `npm start` runs all of it on your computer. [What that needs](README.md#how-to-run)

### What `npm ls` complains about

`npm ls --all` ends with an error, as some packages ask for other versions than we have. These are meant to be so. Anything else it calls `invalid` or `missing` is new, so look into it.

| Package | Who asks for another | Why it stays |
|---|---|---|
| `@reown/appkit`, `@walletconnect/sign-client`, `@hot-wallet/sdk` | Stellar Wallets Kit | We offer none of these wallets, so an [empty package](SECURITY.md#packages-we-leave-out) stands in for each |
| `semver` | Freighter's package, 7.7.1 | 7.8.6 has a fix that 7.7.1 lacks |
| `axios` | Stellar's SDK, 1.20.0 | `npm audit` warns about that one, and not about 1.23.0. Some versions of npm only mark it `overridden` |
| `typescript` | Twind, in Stellar Wallets Kit, 4.8 | It asks for it only for its types, and we check our code with 7.1.2 |

## Where things are, and what to test

Run the lines for what you changed. GitHub runs all of them on your pull request.

| Folder | What it is | Test |
|---|---|---|
| `gateway` | Runs a session, and sends to Stellar | `npm run test:quick` |
| `stellar` | The hub, and other contracts on Stellar | `(cd stellar && cargo test)` |
| `engine` | The port, and other contracts on the session | `(cd engine && cargo test)` |
| `apps/dice` and the other apps | The page, and the app's programs | `npm test -w apps/dice` |
| `apps/dice/contract` | The app's contract on the session | `(cd engine && cargo test -p dice)` |
| `apps/dice/stellar` | The app's contract on Stellar | `(cd stellar && cargo test -p flyby-dice)` |
| `apps/*.ts` | What the apps share, such as sign-in | `node --test --experimental-test-module-mocks "apps/*.test.ts"` |
| `sdk`, `site` | The SDK, and flyby.network | `npm test -w site` |

- **Any TypeScript:** `npm run check` looks at the types. It also stops at an import, a variable or a parameter that nothing uses, unless a parameter's
  name begins with `_`, at a method that takes the place of another without the word `override`, and at a `case` that runs on into the next.
- **A contract on the session:** `npm run check:clippy` looks for common mistakes. It uses the compiler that `engine/rust-toolchain.toml` names.
- **The gateway with a real engine:** `npm test` runs everything, also what kills the engine and counts the money afterwards. It needs Docker, and a
  [private Stellar network](https://flyby.network/docs/project/#tests) once before.
- **A bug fix** comes with a test that fails without it.

## The core, and where to start reading

Four files are the core. Read them in this order. The lines were counted on 30 December 2026, with comments and empty ones:

| | File | Lines | What it is | Tests |
|---|---|---|---|---|
| 1 | [`stellar/hub/src/lib.rs`](stellar/hub/src/lib.rs) | 1,630 | The hub on Stellar: locks records, checks commits, holds deposits | `src/test.rs` beside it |
| 2 | [`engine/port/src/lib.rs`](engine/port/src/lib.rs) | 201 | The port, the hub's other half on the session | `tests/port.rs` in `engine/port` |
| 3 | [`gateway/src/bridge.ts`](gateway/src/bridge.ts) | 1,393 | Carries records, commits and tokens between the two | [`bridge.test.ts`](gateway/test/bridge.test.ts) |
| 4 | [`gateway/src/member.ts`](gateway/src/member.ts) | 2,067 | A council member: runs every block again before it signs | [`member.test.ts`](gateway/test/member.test.ts), [`council.test.ts`](gateway/test/council.test.ts) |

After those come three more in `gateway/src`: `stellar.ts` (532 lines, sends to Stellar), `payments.ts` (350, who is
owed a withdrawal) and `results.ts` (533, what each player won).

To read without the apps, take the `flyby-core` archive of a [release](https://github.com/FlybyNetwork/flyby/releases). The session's engine is Thruput's with
our patches, and [a table](https://flyby.network/docs/operator/#patches) says what each is for.

The two long files, from top to bottom. The names are functions to search for, and the sentences in italics are the names of tests.

**`bridge.ts`**, all tested in `bridge.test.ts`. [How it sends](https://flyby.network/docs/project/#bridge) has the rules in full.

| Part | What it guards | A test to begin with |
|---|---|---|
| `startBridge` | Starts the loops. Each can stop at any point and be repeated | *after a restart nothing goes out that is older than what Stellar has* |
| `bringIn` to `arrive` | Each record and deposit from Stellar is taken in once and in order | *more Stellar events than one read holds are all taken in, across a restart* |
| `expect` to `letGo` | An app that doesn't answer holds up only itself | *an app that never answers holds up only itself* |
| `wantBack` to `askRelease` | A record that is asked for goes home | *a hand-back asked for before a restart is still asked for after it* |
| `collect` | Takes nothing from a block that the engine could still lose | *nothing is sent from a block that a kill could still undo* |
| `nextToSend` to `health` | Every app gets its turn | *an app whose release Stellar refuses gets no more turns than others* |
| `sendCommits` to `tryCommit` | Commits land in order, and a refused one holds up no other record | *a record Stellar will not take holds up nobody else* |
| `look` to `dropActions` | After a lost answer it asks the hub, and repeats nothing | *a lost reply repeats no action while other records are held* |
| `sendCashOuts` to `pay` | Each payout is made once, and what is missing stays owed | *whatever happens, a payout is made once, and payouts are held only while Stellar holds too little* |

**`member.ts`**. The tests are in `member.test.ts`, and those with a C in `council.test.ts`, which needs the engine and a private Stellar network.

| Part | What it guards | A test to begin with |
|---|---|---|
| `remember` to `takeKey` | A key signs only with its memory of what it signed | *a key signs only for the folder that remembers what it signed* |
| `startMember`: `asked` to `signatureFor` | Only the operator may ask, and what isn't signed is written down | C: *a member looks into nothing that its operator did not ask* |
| `agreeOn` to `checkSent` | Signs only what its own engine says too | C: *a member signs neither more than was cashed out nor another state* |
| `follow` | The main loop: gets blocks, runs them, compares | C: *a member stops for good when a block is not what its calls make* |
| `firstLook` to `startEngine` | Stays with one session, and begins again if its engine is spoiled | C: *a member that watches one session does not join another* |
| `checkOrder`, `runAgain` | No block is left out, and each comes out the same | *blocks that skip one or go back in time are named* |
| `checkCode` to `checkRests` | The contracts are ours, and tokens come only from Stellar | C: *a deposit the operator makes up is never paid out* |
| `Arrivals` | Reads by itself what came in on Stellar | *a member finds arrivals on every page, after a restart, and when its place is too old* |
| `Seen` | Its memory on disk: blocks, questions, signatures | *a block that was seen cannot come back as another one* |

## If you change a contract

The built contracts are in the repository, in `contracts/engine` and `contracts/stellar`, with their TypeScript in `sdk/src/bindings` and in each app's
`src`. So anybody can compare what runs with what's here. Build them again and commit what changes:

```sh
npm run contracts -- dice
```

That's for one app. `npm run contracts` alone builds all, and is needed after a change in `engine`, `stellar` or a crate that several contracts use.

GitHub builds every contract again and compares each byte. The bytes are the same only with Rust 1.99.1, `stellar` 30.0.1 and a Mac with an Apple chip.
On Linux `budget`, `flyby_counter` and `flyby_oracle` come out with the same functions in another order.
Another version of `stellar` already changes the files in `contracts/stellar`, as it writes its number into them. So the check `contracts` can fail
though your change is fine. Its page then offers the right files as a download called `built`: delete those that its log marks with D, unpack the download over your copy and commit. GitHub doesn't run the checks of a first pull request before one of us has looked at it.

`apps/holdfast/page/rules` has built files too: `npm run rules -w apps/holdfast`.

## The pull request

- Say what changes and why, and how you tested it.
- One thing in each pull request. A fix and a tidying-up are two.
- If people who build on Flyby have to change something, add it to the [changelog](site/docs/changelog/index.html).
- Write for somebody who doesn't know the project: short sentences, plain words, and numbers that you measured.
- Never commit keys. They're in the folders called `data` and in `.env` files, which git ignores.

What you send is under [Apache 2.0](LICENSE), like the rest. Only send what you may pass on. Please also read
[how we treat each other](https://github.com/FlybyNetwork/.github/blob/main/CODE_OF_CONDUCT.md).
