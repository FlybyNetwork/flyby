#!/bin/sh
# Prints a hash of the rules' source and of what was built of it.
cd "$(dirname "$0")"
sh ../../../../contracts/sources.sh apps/holdfast/page/rules/Cargo.toml apps/holdfast/page/rules/Cargo.lock apps/holdfast/page/rules/src \
  apps/holdfast/page/rules/rules.wasm apps/holdfast/page/rules/bots.wasm
