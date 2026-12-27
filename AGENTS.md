# Working in this repository

- To build an app on Flyby, read [site/public/skill.md](site/public/skill.md) in full and follow it.
- `npm run new -- <name>` makes an app. Leave the ones in `apps/` alone unless you were asked to change them.
- `npm start` runs a session and every app on Stellar testnet, and goes on until you stop it.
- Tests: `npm test`, `(cd engine && cargo test)`, `(cd stellar && cargo test)`.
- Never print or commit keys. They are in the folders called `data` and in `.env` files.
