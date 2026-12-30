#!/bin/sh
# Says how many days a session's disk lasts at its pace of the last day, whether it pays out and has prices, and whether the programs of these
# pages do their jobs: sh live/room.sh <gateway> <file for what it saw> [<page>…]. Each page with a program has alive.json, and Budget's has shop.json.
# What npm start keeps on Stellar for a page is told by a file such as app-kept.json.
# Run it every ten minutes, by cron for example. It needs node, and prints one line: "ok", "soon" or "now" first, and why.
# What is used and then freed still counts as used, so big files that came and went can warn too early for up to a day.
# A session with --keep-hours fills its disk and frees it again, so there only what is free counts, not the pace.
# If its /status has no keepHours yet, put KEEP_HOURS=24, or what it keeps, in front of sh.
set -eu
# At 10 GB a session slows down, and at 35% of its memory too. At 55% it takes only cash-outs: gateway/src/space.ts.
SLOW_GB=10 SOON_DAYS=10 NOW_DAYS=5 NOW_GB=30 SOON_MEMORY=0.3 NOW_MEMORY=0.5
[ $# -ge 2 ] || { sed -n '2,8p' "$0"; exit 1; }
gateway=$1 file=$2; shift 2
command -v node > /dev/null || { echo "now: this needs node, so nobody looks after $gateway"; exit; }
now=$(date +%s)
# Every value of a JSON text on a line of its own, such as link.results.seconds=3.
flat() {
  node -e '
    const say = (at, it) => it !== null && typeof it === "object" ? Object.entries(it).forEach(([key, one]) => say(at ? `${at}.${key}` : key, one)) : console.log(`${at}=${String(it).replaceAll("\n", " ")}`);
    try { say("", JSON.parse(require("fs").readFileSync(0, "utf8"))); } catch {}'
}
status=$(curl -fsS -m 20 "$gateway/status" 2>/dev/null | flat)
of() { printf '%s\n' "$status" | sed -n "s|^$1=||p"; }
gb=$(of freeGb) memory=$(of memory) keep=${KEEP_HOURS:-$(of keepHours)}
[ -n "$gb" ] || { echo "now: $gateway doesn't answer"; exit; }
# In seconds. Cash-outs go one a ledger, so a minute or two is only a queue.
SLOW=300
# npm start renews what an app has on Stellar every 20 minutes if that is due, and weeks are left when it stops.
RENEW=10800
number() { of "$1" | grep . || echo 0; }
late() { [ "$(number "$1")" -ge "$SLOW" ]; }
# A time in milliseconds that is later than now, by more than two clocks may differ: it would look fresh for as long as it is ahead.
ahead() { [ $((${1:-0} / 1000 - now)) -ge "$SLOW" ]; }
stuck=
[ "$(of cashOuts.held)" != true ] || stuck="$stuck, payouts are held as the hub's books have less than the session owes"
# Refused for a reason that is not known, so many are hardly each account's own fault: site/src/refused.ts.
MANY=10 odd=$(($(number cashOuts.failed) - $(number cashOuts.noTrustline) - $(number cashOuts.tooLittle) - $(number cashOuts.fullOrFrozen)))
[ $odd -ge $MANY ] && stuck="$stuck, Stellar refuses $odd payouts for no known reason"
late cashOuts.seconds && stuck="$stuck, someone has waited five minutes for a payout"
late link.seconds && stuck="$stuck, no commit has landed on Stellar for five minutes"
late link.index && stuck="$stuck, the engine's index of events is five minutes behind"
late link.read && stuck="$stuck, what the session sends to Stellar was not read for five minutes"
late link.heard && stuck="$stuck, nothing was heard from Stellar for five minutes"
late link.results.failing && stuck="$stuck, no results have reached Stellar for five minutes (if somebody asks for a sign of life, the operator can be closed after a day of that)"
[ "$(number link.newKeys)" != 0 ] && stuck="$stuck, other keys were announced on the hub to sign for this operator"
none=$(of 'noPrice.[0-9]*' | paste -sd, -)
[ -z "$none" ] || stuck="$stuck, no price for $none in the last minute. If the exchanges are too far apart, it comes back by itself"
warn= on=$(of council.on)
if [ -n "$on" ]; then
  need=$(($(number council.threshold) - 1)) all=$(of 'council.members.[0-9]*.key' | wc -l | tr -d ' ') refusing=$(number council.refusing)
  [ "$refusing" -gt 0 ] && stuck="$stuck, $refusing of the council signs nothing more"
  if [ "$on" -lt "$need" ]; then stuck="$stuck, only $on of the council are at work and $need have to sign"
  elif [ "$on" -lt "$all" ]; then warn=", $((all - on)) of the council's $all away"; fi
fi
for page; do
  # A page that runs from its sources answers with itself for a file that isn't there.
  at=
  for of in alive shop; do [ -n "$at" ] || at=$(curl -fsS -m 20 "$page/$of.json" 2>/dev/null | flat | sed -n 's/^at=\([0-9]*\)$/\1/p'); done
  kept= alone= wrong=
  for of in app counter oracle; do
    note=$(curl -fsS -m 20 "$page/$of-kept.json" 2>/dev/null | flat) one=
    one=$(printf '%s\n' "$note" | sed -n 's/^at=\([0-9]*\)$/\1/p')
    [ -n "$one" ] || continue
    ! ahead "$one" || wrong=yes
    [ "${kept:-$one}" -lt "$one" ] || kept=$one
    case $note in *alone=true*) alone=yes;; esac
  done
  [ -z "$kept" ] || [ $((now - kept / 1000)) -lt "$RENEW" ] || stuck="$stuck, the contracts of $page on Stellar were not renewed for three hours, which stops their commits in a week or two"
  ! ahead "$at" || wrong=yes
  [ -z "$wrong" ] || stuck="$stuck, a time that $page tells is later than now, so a clock is or was wrong and nobody knows whether its program does its jobs"
  [ -z "$alone" ] || [ -n "$at" ] || continue
  # It's in milliseconds.
  [ $((now - ${at:-0} / 1000)) -lt "$SLOW" ] || stuck="$stuck, the program of $page hasn't done all its jobs for five minutes"
done
seen=$({ cat "$file" 2>/dev/null || true; echo "$now $gb"; } | awk -v day=$((now - 86400)) '$1 >= day')
lost=
{ [ ! -d "$file" ] && echo "$seen" > "$file.new" && mv "$file.new" "$file"; } 2>/dev/null || lost=", but $file can't be written"
echo "$seen" | awk -v slow=$SLOW_GB -v soon=$SOON_DAYS -v act=$NOW_DAYS -v least=$NOW_GB -v memory="$memory" -v much=$SOON_MEMORY -v most=$NOW_MEMORY -v lost="$lost" -v stuck="$stuck" -v warn="$warn" -v keep="$keep" '
  NR == 1 { from = $1; low = $2 }
  # Room that was freed takes nothing off what was used. Up and down by one is only rounding, as the session tells whole GB.
  $2 < low { used += low - $2; low = $2 }
  $2 > low + 1 { low = $2 }
  { to = $1; has = $2 }
  END {
    # A short burst counts as six hours of use, and one GB less can be next to nothing.
    time = to - from < 21600 ? 21600 : to - from
    days = used > 1 && !(keep > 0) ? (has - slow) / used * time / 86400 : 999
    if (days < 0) days = 0
    word = has < least || days < act || memory + 0 > most + 0 || lost || stuck ? "now" : days < soon || warn || memory + 0 > much + 0 ? "soon" : "ok"
    left = keep > 0 ? "the blocks of the last " keep " hours are kept" : days < 999 ? sprintf("%.1f days until it slows down", days) : "no growth to tell yet"
    share = memory == "" ? "an unknown part" : sprintf("%d%%", memory * 100)
    printf "%s: %d GB free, %s, %s of the memory in use%s%s\n", word, has, left, share, stuck, warn lost
  }'
