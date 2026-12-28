#!/bin/sh
# Builds the game's rules for the page (rules.wasm), and with the computer players' brain for page/bots (bots.wasm).
# built.txt keeps a hash of their source, and CI compares. Needs Rust with the wasm32-unknown-unknown target.
set -eu
cd "$(dirname "$0")"
target=wasm32-unknown-unknown
# No path of the machine that builds goes into them.
export RUSTFLAGS="--remap-path-prefix $PWD=rules --remap-path-prefix $(rustc --print sysroot)=rust"
cargo build --locked --release --target $target
cp target/$target/release/holdfast_sim.wasm rules.wasm
cargo build --locked --release --target $target --features bots
cp target/$target/release/holdfast_sim.wasm bots.wasm
sh sources.sh > built.txt
