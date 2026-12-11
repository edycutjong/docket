#!/bin/sh
# Stop the supervised worker gracefully: the stop file ends the restart loop, SIGTERM lets the worker finish its tick,
# write a heartbeat and log STOP. (Match only the node process — the supervisor's own command line contains the path.)
cd "$(dirname "$0")/.."
touch data/worker.stop
pkill -TERM -f '^node .*src/worker/main\.ts' || true
echo "stop requested"
