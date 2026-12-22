#!/bin/sh
# Regenerates the contract bindings from the built contracts. Build those first:
# `stellar contract build` in stellar/, `thruput build --bindings ts` in engine/.
set -eu
cd "$(dirname "$0")"

cp ../engine/target/thruput/flyby_*.ts src/bindings/
cp ../engine/target/thruput/tapline.ts ../apps/tapline/src/tapline.ts

# The Stellar generator writes a package; only its compiled module is kept.
tmp=src/bindings/tmp
trap 'rm -rf "$tmp"' EXIT
for name in hub counter; do
  npx --no-install stellar-js generate --overwrite --output-dir "$tmp" \
    --contract-name "$name" --wasm "../stellar/target/wasm32v1-none/release/flyby_$name.wasm" >/dev/null
  npx --no-install tsc --ignoreConfig --target es2024 --module nodenext --declaration \
    --skipLibCheck --outDir "src/bindings/stellar/$name" "$tmp"/src/*.ts
done
