#!/bin/bash
# A first start on a clean Ubuntu 24.04, with the time of each step: once with the engine downloaded, and once with it built from Thruput's release.
# Usage: evidence/first-start.sh [downloaded|built]    It needs only Docker, on Linux with an x86-64 processor. Its containers go at the end.
# REPO=<address or bundle> clones from somewhere else. ENGINE=<file> puts that build of the engine where the download would, for one that isn't
# published yet. Nothing is downloaded then, so that isn't a measurement.
set -euo pipefail
box=flyby-first-$$ dir=$(mktemp -d "${TMPDIR:-/tmp}/flyby-first-XXXXXX")
trap 'docker rm -f $box >/dev/null 2>&1 || :; rm -rf "$dir"' EXIT
trap 'exit 1' INT TERM HUP
cat > "$dir/steps.sh" <<'STEPS'
set -uo pipefail
way=$1 repo=$2 log=$HOME/start.log all=0
stamp() { while IFS= read -r line; do printf '%5d s | %s\n' $((SECONDS - from)) "${line//$'\e'\[[0-9]m/}"; done; }
took() { local s=$((SECONDS - from)); all=$((all + s)); printf '= %d s\n' "$s"; }
step() {
  from=$SECONDS
  printf '\n$ %s\n' "$1"
  bash -c "$1" 2>&1 </dev/null | stamp || { echo "= It failed after $((SECONDS - from)) s"; exit 1; }
  took
}
rust() { step "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y"; }
export PATH="$HOME/.cargo/bin:$PATH"

[ "$way" = downloaded ] || rust
[ "$way" = downloaded ] || echo "Rust is one of the tools here, so its time isn't counted"
all=0
step "git clone $repo flyby"
cd flyby; echo; git log -1 --format='Commit %h of %cd' --date=iso-local
if [ -f /engine.tgz ]; then
  node -e 'import("./gateway/src/build.ts").then(({ folderIn, listOf }) => {
    const { mkdirSync, writeFileSync } = require("node:fs"), dir = folderIn(process.cwd() + "/.tools");
    mkdirSync(dir, { recursive: true });
    require("node:child_process").execFileSync("tar", ["-xzf", "/engine.tgz"], { cwd: dir });
    writeFileSync(dir + "/files.txt", listOf(dir));
  })' || exit 1
  echo "The engine was put there beforehand, so this doesn't measure the download"
fi

from=$SECONDS start="npm start"; [ "$way" = downloaded ] || start="npm start -- --release"
printf '\n$ %s\n' "$start"
: > "$log"
{ $start; echo "It ended with $?"; } >> "$log" 2>&1 </dev/null &
tail -n +1 -f "$log" 2>/dev/null | stamp & shows=$!
until grep -q 'Ctrl-C stops everything\|^It ended with' "$log"; do
  [ $((SECONDS - from)) -lt 2400 ] || { echo "= It isn't up after 40 minutes"; exit 1; }
  sleep 0.5
done
sleep 1; ! grep -q '^It ended with' "$log" || { echo "= It failed after $((SECONDS - from)) s"; exit 1; }
place=release; [ "$way" = built ] || place=engine-
grep -q "^.*The engine is .*, from .*/\.tools/$place" "$log" || { echo "= It runs another engine than this is to measure"; exit 1; }
for page in http://localhost:5172/fly/ $(sed -n 's/^[^|]*[^ ]  *\(http:\/\/localhost:[0-9]*\|http:\/\/127.0.0.1:8787\/status\)$/\1/p' "$log"); do
  curl -fsS -m 30 -o /dev/null "$page" || { echo "= $page doesn't answer"; exit 1; }
  echo "        | $page answers"
done
! grep -q '^Left out' "$log" || { echo "= Some apps didn't start"; exit 1; }
took; printf '\n%d s from the clone until every page answered\n' "$all"
kill $shows 2>/dev/null

echo; echo "A record goes to that session and back"
step "npm run example"
[ "$way" = downloaded ] || exit 0

echo; echo "An app of one's own, with that session running"; all=0
rust
step "rustup target add wasm32v1-none"
step 'curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$HOME/.cargo/bin"'
step "npm run new -- garden"
step "npm run contracts -- garden"
from=$SECONDS; printf '\n$ npm run dev -w @flyby/garden\n'
: > "$HOME/dev.log"; tail -f "$HOME/dev.log" 2>/dev/null | stamp &
npm run dev -w @flyby/garden >> "$HOME/dev.log" 2>&1 </dev/null & dev=$!
until curl -fsS -m 5 http://127.0.0.1:5180/app.json 2>/dev/null | grep -q '"home":"C'; do
  kill -0 $dev 2>/dev/null && [ $((SECONDS - from)) -lt 600 ] || { sleep 1; echo "= Its page didn't come up"; exit 1; }
  sleep 0.5
done
sleep 1; took
printf '\n%d s from Rust until the page of the new app answered, with its contracts on Stellar testnet\n' "$all"
STEPS

one() {
  local mounts=() repo=${REPO:-https://github.com/FlybyNetwork/flyby}
  if [ -f "$repo" ]; then mounts+=(-v "$(realpath "$repo"):/flyby.bundle:ro"); repo=/flyby.bundle; fi
  if [ "$1" = downloaded ] && [ -n "${ENGINE:-}" ]; then mounts+=(-v "$(realpath "$ENGINE"):/engine.tgz:ro"); fi
  docker run -d --init --memory 8g --cpus 6 --ulimit core=0 --name $box "${mounts[@]}" ubuntu:24.04 sleep 14400 >/dev/null
  echo "== The engine is $1. $(date -u '+%F %H:%M UTC'), $(sed -n 's/^model name.*: //p' /proc/cpuinfo | head -1), 6 of $(nproc) threads and 8 GB of memory, load $(cut -d' ' -f1 /proc/loadavg)"
  # A clean computer has these already, or gets them first: they aren't counted.
  docker exec $box bash -c 'set -e; export DEBIAN_FRONTEND=noninteractive; apt-get update; apt-get install -y ca-certificates curl git build-essential libdbus-1-3
    cd /tmp; curl -fsSO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt; file=$(grep -o "node-v.*-linux-x64.tar.gz$" SHASUMS256.txt)
    curl -fsSO "https://nodejs.org/dist/latest-v24.x/$file"; grep " $file$" SHASUMS256.txt | sha256sum -c; tar -xzf "$file" -C /usr/local --strip-components 1; useradd -m -s /bin/bash new' >"$dir/tools.log" 2>&1 || { tail -20 "$dir/tools.log"; exit 1; }
  docker exec $box bash -c '. /etc/os-release; echo "$PRETTY_NAME, Node $(node -v), npm $(npm -v), git, curl, a C compiler and libdbus. A new user with an empty home folder"'
  docker exec -i $box tee /steps.sh < "$dir/steps.sh" >/dev/null
  docker exec -u new -w /home/new -e HOME=/home/new $box bash /steps.sh "$1" "$repo"
  docker rm -f $box >/dev/null; echo
}
docker pull -q ubuntu:24.04 >/dev/null
case ${1:-both} in
  both) one downloaded; one built ;;
  downloaded | built) one "$1" ;;
  *) sed -n '3,5p' "$0"; exit 1 ;;
esac
