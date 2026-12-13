#!/bin/sh
# Launch the Docket worker detached on a dev machine, under a restart loop (the stand-in for systemd Restart=always that ran
# the ledger on the team's Mac until 2026-12-13). Production is the VPS: deploy/docket-worker.service. Never run two workers
# on one ledger/anchor key. Keys come from ~/.config/{coingecko,docket} at launch.
# Stop: scripts/worker-stop.sh. On a VPS use deploy/docket-worker.service instead.
set -e
cd "$(dirname "$0")/.."
set -a; . "$HOME/.config/coingecko/coingecko.env"; [ -f "$HOME/.config/docket/llm.env" ] && . "$HOME/.config/docket/llm.env"; set +a
mkdir -p data
if [ -f data/supervisor.pid ] && kill -0 "$(cat data/supervisor.pid)" 2>/dev/null; then echo "already running (supervisor pid $(cat data/supervisor.pid))"; exit 0; fi
[ -f data/worker.stop ] && mv data/worker.stop data/worker.stop.prev
nohup caffeinate -is sh -c 'while [ ! -f data/worker.stop ]; do ./node_modules/.bin/tsx src/worker/main.ts; echo "$(date -u +%FT%TZ) worker exited $? — restart in 5 s" >> data/worker-stdout.log; sleep 5; done' >> data/worker-stdout.log 2>&1 &
echo $! > data/supervisor.pid
echo "launched supervisor pid $(cat data/supervisor.pid)"
