#!/bin/sh
# Says how many days a session's disk lasts at its pace of the last day: sh live/room.sh <gateway> <file for what it saw>
# Run it every ten minutes, by cron for example. It prints one line: "ok", "soon" or "now" first, and why.
set -eu
# At 10 GB a session slows down, and at 35% of its memory too: gateway/src/space.ts.
SLOW_GB=10 SOON_DAYS=10 NOW_DAYS=5 NOW_GB=30 SOON_MEMORY=0.3
[ $# = 2 ] || { sed -n '2,3p' "$0"; exit 1; }
now=$(date +%s)
status=$(curl -fsS -m 20 "$1/status" 2>/dev/null) || status=
number() { printf '%s' "$status" | sed -n "s/.*\"$1\":\([0-9.]*\).*/\1/p"; }
gb=$(number freeGb) memory=$(number memory)
[ -n "$gb" ] || { echo "now: $1 doesn't answer"; exit; }
touch "$2"
# Only the last day counts, and only since the disk last got bigger.
{ awk -v day=$((now - 86400)) '$1 >= day' "$2"; echo "$now $gb"; } | awk '$2 > last + 5 { n = 0 } { line[n++] = $0; last = $2 } END { for (i = 0; i < n; i++) print line[i] }' > "$2.new"
mv "$2.new" "$2"
awk -v slow=$SLOW_GB -v soon=$SOON_DAYS -v act=$NOW_DAYS -v least=$NOW_GB -v memory="${memory:-0}" -v most=$SOON_MEMORY '
  NR == 1 { from = $1; had = $2 }
  { to = $1; has = $2 }
  END {
    # It tells whole GB, so a few hours say nothing yet.
    days = to - from >= 21600 && had > has ? (has - slow) / (had - has) * (to - from) / 86400 : 999
    word = has < least || days < act ? "now" : days < soon || memory + 0 > most + 0 ? "soon" : "ok"
    left = days < 999 ? sprintf("%.1f days until it slows down", days) : "no growth to tell yet"
    printf "%s: %d GB free, %s, %d%% of the memory in use\n", word, has, left, memory * 100
  }' "$2"
