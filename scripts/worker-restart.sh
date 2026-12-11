#!/bin/sh
# Restart the worker process only (e.g. to load new code); the supervisor loop starts it again within 5 s.
cd "$(dirname "$0")/.."
pkill -TERM -f '^node .*src/worker/main\.ts' || true
echo "restart requested"
