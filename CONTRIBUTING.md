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

- **Any TypeScript:** `npm run check` looks at the types.
- **The gateway with a real engine:** `npm test` runs everything, also what kills the engine and counts the money afterwards. It needs Docker, and a
  [private Stellar network](https://flyby.network/docs/project/#tests) once before.
- **A bug fix** comes with a test that fails without it.

## If you change a contract

The built contracts are in the repository, in `contracts/engine` and `contracts/stellar`, with their TypeScript in `sdk/src/bindings` and in each app's
`src`. So anybody can compare what runs with what's here. Build them again and commit what changes:

```sh
npm run contracts -- dice
```

That's for one app. `npm run contracts` alone builds all, and is needed after a change in `engine`, `stellar` or a crate that several contracts use.

GitHub builds every contract again and compares each byte. The bytes are the same only with Rust 1.99.1, `stellar` 30.0.1 and a Mac with an Apple chip.
Another version of `stellar` already changes the files in `contracts/stellar`, as it writes its number into them. So the check `contracts` can fail
though your change is fine. Its page then offers the right files as a download called `built`: unpack them over your copy and commit them. GitHub doesn't run the checks of a first pull request before one of us has looked at it.

`apps/holdfast/page/rules` has built files too: `npm run rules -w apps/holdfast`.

## The pull request

- Say what changes and why, and how you tested it.
- One thing in each pull request. A fix and a tidying-up are two.
- If people who build on Flyby have to change something, add it to the [changelog](site/docs/changelog/index.html).
- Write for somebody who doesn't know the project: short sentences, plain words, and numbers that you measured.
- Never commit keys. They're in the folders called `data` and in `.env` files, which git ignores.

What you send is under [Apache 2.0](LICENSE), like the rest. Only send what you may pass on. Please also read
[how we treat each other](https://github.com/FlybyNetwork/.github/blob/main/CODE_OF_CONDUCT.md).
