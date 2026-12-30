# Working in this repository

## How to run

```sh
npm start
```

- Then open http://localhost:5172/fly/.
- It starts a session on Stellar testnet, the site and every app, and goes on until you stop it with `Ctrl-C`.
- Set-up: Node 22.18 or newer. It gets the packages and the engine itself. Rust only where there's no finished build of the engine (Linux on x86-64 with glibc 2.39, Macs with an Apple chip and macOS 26), and to build contracts. With only Docker: `docker compose up`.
- Environment variables: none needed. Test accounts are made and paid for as it starts.
- The first start takes a few minutes longer. When it's ready it prints the address of every page. `curl http://127.0.0.1:8787/status` lists the hub and the contracts.
- It needs 8 GB of memory and over 10 GB of free disk. `npm start -- --apps site,tapline` starts less.
- Without starting anything: `npm ci`, then `npm run example -- https://session.flyby.network`. It takes a record through our public session in about a minute and links each transaction on Stellar.

[The project's page](site/docs/project/index.html) says what's real and what's a stand-in, and the README [what isn't finished](README.md#unfinished).

## Changing things

- To build an app on Flyby, read [site/public/skill.md](site/public/skill.md) in full and follow it.
- `npm run new -- <name>` makes an app. Leave the ones in `apps/` alone unless you were asked to change them.
- To build contracts: `rustup target add wasm32v1-none`, and the `stellar` tool, 30 or newer. On a Mac `brew install stellar-cli`, on Linux `curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"` in this folder. Ignore its hint about `PATH`, as the build adds the folder. Don't build it with cargo.
- Tests: start with `npm ci`, then `npm run test:quick`. It takes about six minutes and needs no engine, no Docker and no keys. All of them are `npm test`, `(cd engine && cargo test)`, `(cd stellar && cargo test)`. `npm test` needs Docker and a private Stellar network: once, run `npm start -- --network local` until every page is up, then stop it. Stop any other session first, as they use the same ports.
- Never print or commit keys. They are in the folders called `data` and in `.env` files.
