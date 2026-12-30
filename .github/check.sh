#!/bin/sh
# Runs the `typescript` job of workflows/check.yml on the last commit the way GitHub does: in a new container with
# Node and no engine. After `npm ci` it has no network either, so a test that fetches one shows. A red step doesn't end it.
# Needs Docker. Trixie, as our engine needs a glibc as new as that of GitHub's Ubuntu. CORES says which four it gets, as many as GitHub gives.
set -eu
cd "$(dirname "$0")/.."
box=flyby-check-$$
trap 'docker rm -f $box >/dev/null 2>&1' EXIT
docker run -d --init --cpuset-cpus "${CORES:-0-3}" --name $box -u node node:24-trixie sleep 36000 >/dev/null
docker exec $box mkdir /home/node/flyby
git archive HEAD | docker exec -i -w /home/node/flyby $box tar -xf -
docker exec -w /home/node/flyby $box sh -c 'git init -q && git add -A && git -c user.name=check -c user.email=check@localhost commit -qm check'
awk '/^  [a-z]+:$/ { ours = $1 == "typescript:" }
  !ours { next }
  /^ +- / { if (run) print dir "\t" run; run = ""; dir = "." }
  sub(/^ +- run: /, "") { run = $0 }
  sub(/^ +working-directory: /, "") { dir = $0 }
  END { if (run) print dir "\t" run }' .github/workflows/check.yml >/tmp/$box
trap 'docker rm -f $box >/dev/null 2>&1; rm -f /tmp/$box' EXIT
[ -s /tmp/$box ] || { echo "No steps in check.yml" >&2; exit 1; }
red=0
while IFS="$(printf '\t')" read -r dir run <&3; do
  began=$(date +%s) code=0
  echo "== $run"
  case $run in
    *door.check.sh) sh -c "$run" || code=$? ;;
    *) docker exec -w "/home/node/flyby/$dir" $box sh -c "$run" || code=$? ;;
  esac
  [ "$run" != "npm ci" ] || docker network disconnect bridge $box
  echo "== exit $code after $(($(date +%s) - began)) s: $run"
  [ $code = 0 ] || red=1
done 3</tmp/$box
exit $red
