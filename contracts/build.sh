#!/bin/sh
# Builds every contract, keeps the results here, and regenerates the bindings.
# Needs Rust, and the `stellar` and `thruput` command-line tools.
set -eu
cd "$(dirname "$0")/.."

(cd stellar && stellar contract build)
for name in flyby-port flyby-token flyby-counter flyby-feed flyby-tasks flyby-random tapline overgrow exchange; do
  (cd engine && thruput build --package "$name" --bindings ts)
done
cp engine/target/thruput/*.rv32a contracts/engine/
cp stellar/target/wasm32v1-none/release/flyby_*.wasm contracts/stellar/
cp engine/target/thruput/flyby_*.ts sdk/src/bindings/
for app in tapline overgrow exchange; do
  cp engine/target/thruput/$app.ts apps/$app/src/
done

# The Stellar generator writes a package; only its compiled module is kept.
tmp=sdk/src/bindings/tmp
trap 'rm -rf "$tmp"' EXIT
for name in hub counter overgrow; do
  npx --no-install stellar-js generate --overwrite --output-dir "$tmp" \
    --contract-name "$name" --wasm "contracts/stellar/flyby_$name.wasm" >/dev/null
  npx --no-install tsc --ignoreConfig --target es2024 --module nodenext --declaration \
    --skipLibCheck --outDir "sdk/src/bindings/stellar/$name" "$tmp"/src/*.ts
done
