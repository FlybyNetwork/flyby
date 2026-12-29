#!/bin/sh
# With ONLY_FROM set, a stranger gets no answer from any host of the live web server, and one of those named does.
# One in MEMBERS_FROM gets the session, and no page.
# Needs Docker.
set -eu
cd "$(dirname "$0")"
hosts=$(grep -hoE '^\{\$(VITE|WWW)_[A-Z]*' Caddyfile region.Caddyfile | cut -c3-)
names=$(for h in $hosts; do echo "-e $h=http://$(echo "$h" | tr 'A-Z_' 'a-z-').test"; done)
trap 'docker rm -f flyby-door >/dev/null 2>&1' EXIT
# Checks whether each host answers (yes) or hangs up (no).
ask() {
  docker rm -f flyby-door >/dev/null 2>&1 || true
  # The session is this same server, so that a call that gets past the door has an answer.
  docker run -d --name flyby-door $names -e ONLY_FROM="$1" -e MEMBERS_FROM="${3-}" -e BEHIND=127.0.0.1 -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/region.Caddyfile:/etc/caddy/region.Caddyfile:ro" caddy:2 >/dev/null
  until docker exec flyby-door nc -z 127.0.0.1 80 2>/dev/null; do sleep 0.2; done
  for h in $hosts; do
    for path in / /status /council/1/status /docs/reference/; do
      got=$(docker exec flyby-door wget -S -q -O /dev/null --header "Host: $(echo "$h" | tr 'A-Z_' 'a-z-').test" "http://127.0.0.1$path" 2>&1 | grep -q 'HTTP/' && echo yes || echo no)
      want=$2
      # Asked from the containers' own network, where the gateway is.
      [ "$h $path" != "VITE_GATEWAY /council/1/status" ] || want=yes
      [ -z "${3-}" ] || [ "$h" != VITE_GATEWAY ] || want=yes
      [ "$got" = "$want" ] || { echo "$h$path answers: $got, with ONLY_FROM=$1 MEMBERS_FROM=${3-}" >&2; exit 1; }
    done
  done
}
ask 192.0.2.1/32 no
ask 192.0.2.1/32 no 127.0.0.1/32
ask 127.0.0.1/32 yes
# Its session was not there. Now there is one that never stops talking, and those who asked hang up.
gateway=$(echo "VITE_GATEWAY" | tr 'A-Z_' 'a-z-').test
docker exec flyby-door sh -c '
  while :; do { printf "HTTP/1.1 200 OK\r\n\r\n"; yes; } | nc -l -p 8787 >/dev/null 2>&1; done & talker=$!
  for i in $(seq 40); do { printf "GET /events HTTP/1.1\r\nHost: '"$gateway"'\r\n\r\n"; sleep 0.05; } | nc 127.0.0.1 80 2>/dev/null | head -c 99 >/dev/null; done
  kill $talker'
log=$(docker logs flyby-door 2>&1)
echo "$log" | grep -q '"level":' || { echo "Nothing was logged to look at" >&2; exit 1; }
if echo "$log" | grep -qE '"logger":"http|remote_ip|remote_addr|client_ip|[0-9]->[0-9[]'; then echo "The log has visitors' addresses" >&2; exit 1; fi
echo "The door holds on $(echo "$hosts" | wc -l | tr -d ' ') hosts"
