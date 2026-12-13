#!/usr/bin/env bash
# Deploy the committed HEAD of this repo to the production VPS behind https://docket.edycu.dev and record it as a
# GitHub Deployment (environment "production") with a status. Run from build/ on the maintainer's machine; it needs
# key SSH to the VPS and an authenticated `gh`. No SSH key is stored in GitHub (deliberate: CI never reaches the host).
#
#   scripts/deploy-vps.sh                 # deploy; refuses if the change would restart the worker
#   scripts/deploy-vps.sh --worker        # also restart the worker (only when src/worker, src/lib or the lockfile changed)
#   scripts/deploy-vps.sh --dry-run       # show what would change, deploy nothing
#
# The worker IS the live ledger: every worker restart is a dated gap that is never back-filled, so a worker restart has
# to be asked for explicitly. The web UI holds no keys and restarts freely. Keys stay in /home/docket/.config on the VPS.
set -euo pipefail

HOST="${DOCKET_VPS:-root@31.97.107.136}"
DEST=/opt/docket
URL=https://docket.edycu.dev
REPO=edycutjong/docket
IP="${HOST#*@}"
ALLOW_WORKER=0; DRY=0
for a in "$@"; do
  case "$a" in
    --worker) ALLOW_WORKER=1 ;;
    --dry-run) DRY=1 ;;
    *) echo "unknown flag $a" >&2; exit 2 ;;
  esac
done

cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "✗ working tree not clean: deploy only committed code" >&2; exit 1; }
SHA=$(git rev-parse HEAD)
git fetch -q origin main
[ "$(git rev-parse origin/main)" = "$SHA" ] || { echo "✗ HEAD $SHA is not origin/main: push first (the deployment must point at a public commit)" >&2; exit 1; }

# ship exactly the committed tree: export HEAD, never the working directory (no ignored files, no local data)
SRC=$(mktemp -d); trap 'rm -rf "$SRC"' EXIT
git archive --format=tar HEAD | tar -x -C "$SRC"
# evidence/anchor/ is written by the running worker on the host (anchor receipts): never overwritten or deleted by a deploy
EXCL=(--exclude=evidence/anchor/ --exclude=.git/ --exclude=data/ --exclude=node_modules/ --exclude='.env' --exclude='.env.*' --exclude=graphify-out/)
# itemised dry run: which files would change on the host
CHANGES=$(rsync -rlpn -ci --delete "${EXCL[@]}" "$SRC/" "$HOST:$DEST/" | grep -v '^\.d' | awk '{ $1=""; sub(/^ /,""); print }' || true)
if [ -z "$CHANGES" ]; then echo "= host already at these files ($SHA)"; else echo "Changed on host:"; echo "$CHANGES" | sed 's/^/  /'; fi
WORKER_CHANGED=0; LOCK_CHANGED=0
echo "$CHANGES" | grep -qE '^(deleting )?(src/worker/|src/lib/|config/)' && WORKER_CHANGED=1
echo "$CHANGES" | grep -qE '^(deleting )?package(-lock)?\.json$' && { LOCK_CHANGED=1; WORKER_CHANGED=1; }

if [ "$WORKER_CHANGED" = 1 ] && [ "$ALLOW_WORKER" = 0 ]; then
  echo "✗ worker code, config or dependencies changed: this deploy needs a worker restart, which leaves a dated gap in the" >&2
  echo "  live ledger. Nothing was deployed. Re-run with --worker if that is intended." >&2
  exit 3
fi
[ "$DRY" = 1 ] && { echo "(dry run: nothing deployed)"; exit 0; }

# ---- GitHub Deployment (in_progress) ----
DEP_ID=$(gh api -X POST "repos/$REPO/deployments" --input - -q .id <<JSON
{"ref":"$SHA","environment":"production","auto_merge":false,"required_contexts":[],
 "description":"VPS deploy via scripts/deploy-vps.sh$( [ "$WORKER_CHANGED" = 1 ] && echo ' (worker restarted)')","production_environment":true}
JSON
)
status() { gh api -X POST "repos/$REPO/deployments/$DEP_ID/statuses" -f state="$1" -f environment_url="$URL" \
  -f log_url="https://github.com/$REPO/commit/$SHA" -f description="$2" >/dev/null; }
status in_progress "rsync to $DEST"
trap 'status failure "deploy failed: see the maintainer terminal" || true' ERR
trap 'rm -rf "$SRC"' EXIT

# ---- ship ----
rsync -rlptz --checksum --delete "${EXCL[@]}" "$SRC/" "$HOST:$DEST/"
ssh "$HOST" "find $DEST -path $DEST/data -prune -o -path $DEST/node_modules -prune -o ! -user docket -exec chown docket:docket {} +"
if [ "$LOCK_CHANGED" = 1 ]; then
  echo "· lockfile changed: npm ci on the host"
  ssh "$HOST" "cd $DEST && sudo -u docket npm ci --no-audit --no-fund --loglevel=error"
fi
if [ "$WORKER_CHANGED" = 1 ]; then
  echo "⚠ restarting docket-worker: the ledger gets a dated gap at $(date -u +%FT%TZ) (never back-filled)"
  ssh "$HOST" "systemctl restart docket-worker"
fi
ssh "$HOST" "systemctl restart docket-web"

# ---- health: /healthz, the ledger heartbeat, both units ----
get() { curl -fsS --max-time 10 "$1" 2>/dev/null || curl -fsS --max-time 10 --resolve "docket.edycu.dev:443:$IP" "$1"; }
ok=0
for i in $(seq 1 20); do
  sleep 2
  if get "$URL/healthz" | grep -q '"ok": *true'; then ok=1; break; fi
done
[ "$ok" = 1 ] || { echo "✗ /healthz did not answer ok within 40 s" >&2; false; }
HB=$(get "$URL/api/v1/ledger" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(`${j.heartbeat.age_s} ${j.heartbeat.state} ${j.head_seq}`)})')
read -r AGE STATE HEAD <<<"$HB"
echo "· heartbeat ${AGE}s old, state $STATE, head filing #$HEAD"
[ "$AGE" -lt 600 ] || { echo "✗ worker heartbeat older than 10 min" >&2; false; }
ssh "$HOST" "systemctl is-active docket-web docket-worker" | tr '\n' ' '; echo

status success "deployed $(git rev-parse --short HEAD); heartbeat ${AGE}s, head #$HEAD$( [ "$WORKER_CHANGED" = 1 ] && echo ', worker restarted')"
echo "✓ deployed $SHA → $URL (GitHub deployment $DEP_ID)"
