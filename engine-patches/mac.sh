#!/bin/bash
# The Dockerfile's build for a Mac with an Apple chip, into <folder>/out: bash engine-patches/mac.sh <folder>
# It needs Xcode's tools, rustup, and with Homebrew: llvm lld cmake ninja bison python jemalloc snappy zlib bzip2 lz4 zstd openssl@3.
# Its other libraries come along in out/lib, as Thruput's own release for the Mac has them.
set -euo pipefail
patches=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && cd "$1" && at=$(pwd -P)
source_of() { grep -A1 "github.com/thruputchain/$1.git" "$patches/Dockerfile" | grep -oE '[0-9a-f]{40}' | head -1; }
get() {
  [ -d "$2" ] && return
  git clone -q --no-checkout "https://github.com/thruputchain/$1.git" "$2.part"
  (cd "$2.part" && git checkout -q "$(source_of "$1")" && git submodule update -q --init --recursive && for p in "$patches/$2"/*.patch; do git apply "$p" || exit 1; done)
  mv "$2.part" "$2"
}
get hogd hogd
get thruput-tools thruput
export MACOSX_DEPLOYMENT_TARGET=14.0
# Compilers write the paths of their sources into a program, and in the crates of both programs those have the name of whoever builds it.
c='' rust='' list=''
for map in "$at=/engine" "$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)=/cargo" "$(cd "${RUSTUP_HOME:-$HOME/.rustup}" && pwd -P)=/rustup"; do
  c="$c -ffile-prefix-map=$map" rust="$rust --remap-path-prefix=$map" list="$list,'--remap-path-prefix=$map'"
done

cd "$at/hogd"
[ -d .venv ] || ./scripts/macos-setup.sh
set +u; . scripts/macos-env.sh; set -u
./scripts/fetch.sh
HOGD_DISTRIBUTION_VERSION=0.1.38-rc.2 ./scripts/build.sh -d "$at/build" -t Release -c clang -j "${JOBS:-2}" -x -DHOGD_USE_SCCACHE=OFF -x -DBUILD_BENCHMARKS=OFF \
  -x -DBUILD_ARCHITECTURE=armv8.4-a+crypto+sha3+fp16 -x "-DRUST_BUILD_CPU=apple-m1$rust" hog-devnode
cd "$at/thruput"
CFLAGS=$c CXXFLAGS=$c GROUNDHOG_SOURCE_COMMIT=$(source_of thruput-tools) cargo +1.96.0 build --locked --release -j "${JOBS:-2}" -p thruput \
  --config "target.'cfg(target_os = \"macos\")'.rustflags=[${list#,}]"

rm -rf "$at/out" && mkdir -p "$at/out/contracts" "$at/out/lib" && cd "$at/out"
strip -o hog-devnode "$at/build/hogd/devnode/hog-devnode"
strip -o thruput "$at/thruput/target/release/thruput"
cp "$at/build/built_contracts/genesis_root.rv32a" contracts/
# Which files of Homebrew a program or library names, with the path that each is at.
libraries() {
  otool -L "$1" | awk 'NR > 1 { print $1 }' | while read -r name; do
    case $name in
      /opt/homebrew/*) echo "$name $name" ;;
      @rpath/* | @loader_path/*) for dir in /opt/homebrew/opt/llvm/lib/{c++,unwind,.} /opt/homebrew/lib; do [ -f "$dir/${name##*/}" ] && echo "$name $dir/${name##*/}" && break; done || true ;;
    esac
  done
}
todo=(hog-devnode thruput)
while [ ${#todo[@]} -gt 0 ]; do
  one=${todo[0]} todo=("${todo[@]:1}")
  while read -r name file; do
    base=${file##*/}
    if [ ! -f "lib/$base" ]; then
      cp "$file" "lib/$base" && chmod u+w "lib/$base"
      install_name_tool -id "@executable_path/lib/$base" "lib/$base" 2>/dev/null
      todo+=("lib/$base")
    fi
    install_name_tool -change "$name" "@executable_path/lib/$base" "$one" 2>/dev/null
  done < <(libraries "$one")
done
# Changing a file's names breaks its signature, and macOS runs nothing without one.
codesign --force --sign - lib/*.dylib hog-devnode thruput
shasum -a 256 contracts/* hog-devnode thruput lib/*
