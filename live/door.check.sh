#!/bin/sh
# With ONLY_FROM set, a stranger gets no answer from any host of the live web server, and one of those named does.
# Needs Docker.
set -eu
cd "$(dirname "$0")"
hosts=$(grep -ho '^{$VITE_[A-Z]*' Caddyfile region.Caddyfile | cut -c3-)
names=$(for h in $hosts; do echo "-e $h=http://$(echo "$h" | tr 'A-Z_' 'a-z-').test"; done)
trap 'docker rm -f flyby-door >/dev/null 2>&1' EXIT
# Checks whether each host answers (yes) or hangs up (no).
ask() {
  docker rm -f flyby-door >/dev/null 2>&1 || true
  # The session is this same server, so that a call that gets past the door has an answer.
  docker run -d --name flyby-door $names -e ONLY_FROM="$1" -e BEHIND=127.0.0.1 -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/region.Caddyfile:/etc/caddy/region.Caddyfile:ro" caddy:2 >/dev/null
  until docker exec flyby-door nc -z 127.0.0.1 80 2>/dev/null; do sleep 0.2; done
  for h in $hosts; do
    for path in / /status /council/1/status; do
      got=$(docker exec flyby-door wget -S -q -O /dev/null --header "Host: $(echo "$h" | tr 'A-Z_' 'a-z-').test" "http://127.0.0.1$path" 2>&1 | grep -q 'HTTP/' && echo yes || echo no)
      want=$2
      # Asked from the containers' own network, where the gateway is.
      [ "$h $path" != "VITE_GATEWAY /council/1/status" ] || want=yes
      [ "$got" = "$want" ] || { echo "$h$path answers: $got, with ONLY_FROM=$1" >&2; exit 1; }
    done
  done
}
ask 192.0.2.1/32 no
ask 127.0.0.1/32 yes
# It answered for a session that is not there, which it logs.
log=$(docker logs flyby-door 2>&1)
echo "$log" | grep -q '"request":' || { echo "Nothing was logged to look at" >&2; exit 1; }
if echo "$log" | grep -qE 'remote_ip|client_ip'; then echo "The log has visitors' addresses" >&2; exit 1; fi
echo "The door holds on $(echo "$hosts" | wc -l | tr -d ' ') hosts"
