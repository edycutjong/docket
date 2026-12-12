#!/bin/sh
# Launch the Docket web UI detached on this machine (port 3103 by default), under a restart loop. It holds NO keys: it
# reads the ledger read-only and proxies the one interactive write (admit) to the worker over data/worker.sock.
# Stop: scripts/web-stop.sh. On a VPS use deploy/docket-web.service + deploy/Caddyfile.
set -e
cd "$(dirname "$0")/.."
mkdir -p data
if [ -f data/web-supervisor.pid ] && kill -0 "$(cat data/web-supervisor.pid)" 2>/dev/null; then echo "already running (pid $(cat data/web-supervisor.pid))"; exit 0; fi
[ -f data/web.stop ] && mv data/web.stop data/web.stop.prev
PORT="${PORT:-3103}"
nohup caffeinate -is sh -c "while [ ! -f data/web.stop ]; do PORT=$PORT ./node_modules/.bin/tsx src/web/server.ts; echo \"\$(date -u +%FT%TZ) web exited \$? — restart in 3 s\" >> data/web-stdout.log; sleep 3; done" >> data/web-stdout.log 2>&1 &
echo $! > data/web-supervisor.pid
echo "launched web supervisor pid $(cat data/web-supervisor.pid) on port $PORT"
