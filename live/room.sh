#!/bin/sh
# Says how many days a session's disk lasts at its pace of the last day, and whether it pays out: sh live/room.sh <gateway> <file for what it saw>
# Run it every ten minutes, by cron for example. It prints one line: "ok", "soon" or "now" first, and why.
# What is used and then freed still counts as used, so big files that came and went can warn too early for up to a day.
set -eu
# At 10 GB a session slows down, and at 35% of its memory too. At 55% it takes only cash-outs: gateway/src/space.ts.
SLOW_GB=10 SOON_DAYS=10 NOW_DAYS=5 NOW_GB=30 SOON_MEMORY=0.3 NOW_MEMORY=0.5
[ $# = 2 ] || { sed -n '2,3p' "$0"; exit 1; }
now=$(date +%s)
status=$(curl -fsS -m 20 "$1/status" 2>/dev/null) || status=
number() { printf '%s' "$status" | sed -n "s/.*\"$1\":\([0-9.]*\).*/\1/p"; }
gb=$(number freeGb) memory=$(number memory)
[ -n "$gb" ] || { echo "now: $1 doesn't answer"; exit; }
# In seconds. Cash-outs go one a ledger, so a minute or two is only a queue.
SLOW=300
# Refused for a reason that is not known, so many are hardly each account's own fault: site/src/refused.ts.
MANY=10
# Only its own fields, as those inside it have fields of the same names.
part() { printf '%s' "$status" | awk -v name="\"$1\":{" '(i = index($0, name)) {
  i += length(name)
  for (depth = 1; depth && (c = substr($0, i, 1)) != ""; i++) { if (c == "}") depth--; if (depth == 1) printf "%s", c; if (c == "{") depth++ }
}'; }
of() { part "$1" | sed -n "s/.*\"$2\":\([0-9]*\).*/\1/p" | grep . || echo 0; }
late() { [ "$(of "$1" "$2")" -ge "$SLOW" ]; }
stuck=
case $(part cashOuts) in *'"held":true'*) stuck="$stuck, payouts are held as the hub's books have less than the session owes" ;; esac
late cashOuts seconds && stuck="$stuck, someone has waited five minutes for a payout"
odd=$(($(of cashOuts failed) - $(of cashOuts noTrustline) - $(of cashOuts tooLittle) - $(of cashOuts fullOrFrozen)))
[ $odd -ge $MANY ] && stuck="$stuck, Stellar refuses $odd payouts for no known reason"
late link seconds && stuck="$stuck, no commit has landed on Stellar for five minutes"
late link index && stuck="$stuck, the engine's index of events is five minutes behind"
late link read && stuck="$stuck, what the session sends to Stellar was not read for five minutes"
late link heard && stuck="$stuck, nothing was heard from Stellar for five minutes"
late results failing && stuck="$stuck, no results have reached Stellar for five minutes (if somebody asks for a sign of life, the operator can be closed after a day of that)"
[ "$(of link newKeys)" != 0 ] && stuck="$stuck, other keys were announced on the hub to sign for this operator"
seen=$({ cat "$2" 2>/dev/null || true; echo "$now $gb"; } | awk -v day=$((now - 86400)) '$1 >= day')
lost=
{ [ ! -d "$2" ] && echo "$seen" > "$2.new" && mv "$2.new" "$2"; } 2>/dev/null || lost=", but $2 can't be written"
echo "$seen" | awk -v slow=$SLOW_GB -v soon=$SOON_DAYS -v act=$NOW_DAYS -v least=$NOW_GB -v memory="$memory" -v much=$SOON_MEMORY -v most=$NOW_MEMORY -v lost="$lost" -v stuck="$stuck" '
  NR == 1 { from = $1; low = $2 }
  # Room that was freed takes nothing off what was used. Up and down by one is only rounding, as the session tells whole GB.
  $2 < low { used += low - $2; low = $2 }
  $2 > low + 1 { low = $2 }
  { to = $1; has = $2 }
  END {
    # A short burst counts as six hours of use, and one GB less can be next to nothing.
    time = to - from < 21600 ? 21600 : to - from
    days = used > 1 ? (has - slow) / used * time / 86400 : 999
    if (days < 0) days = 0
    word = has < least || days < act || memory + 0 > most + 0 || lost || stuck ? "now" : days < soon || memory + 0 > much + 0 ? "soon" : "ok"
    left = days < 999 ? sprintf("%.1f days until it slows down", days) : "no growth to tell yet"
    share = memory == "" ? "an unknown part" : sprintf("%d%%", memory * 100)
    printf "%s: %d GB free, %s, %s of the memory in use%s%s\n", word, has, left, share, stuck, lost
  }'
