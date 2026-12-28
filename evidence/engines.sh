# The speed table in this folder's README: both engines by turns, each in a fresh session on a local Stellar network. Run on the server itself.
docker unpause stellar >/dev/null 2>&1; until curl -sf http://127.0.0.1:8400/friendbot -o /dev/null -m 5 || curl -s -m 5 http://127.0.0.1:8400/ >/dev/null; do sleep 2; done
sleep 25; date -u; lscpu | grep "Model name"
for round in 1 2 3; do for engine in pub3 release; do
  [ $engine = release ] && own="" || own="-e FLYBY_ENGINE=/srv/engine/bin/$engine -v /srv/engine/bin:/srv/engine/bin:ro"
  docker run -d --init --oom-score-adj 900 --memory 5g --network host --name speed $own -w /flyby/gateway flyby-live-flyby sh -c 'exec node src/main.ts --network local --host 127.0.0.1 --behind-proxy > /tmp/gate.log 2>&1' >/dev/null
  for i in $(seq 1 90); do docker exec speed grep -q '"kind":"ready"' /tmp/gate.log 2>/dev/null && break; sleep 1; done
  docker exec speed grep -q '"kind":"ready"' /tmp/gate.log || { echo "$engine did not start"; docker exec speed tail -3 /tmp/gate.log | cut -c1-400; }
  sleep 3
  for a in "1 1000 1" "50 100 4" "200 60 6"; do echo "$engine, round $round, players taps programs $a: $(docker exec speed node scripts/crowd.ts http://127.0.0.1:8787 $a 2>&1 | grep -vE '^ *(at |$)' | tail -3 | tr '\n' ' ' | cut -c1-330)"; done
  docker rm -f speed >/dev/null
done; done
