#!/usr/bin/env bash
# Exit-criterion demo for Phase 5 (plan.md §25): start a live preview of the
# Vite fixture, verify it serves, then stop it and prove no orphan process
# remains. Requires the fixture deps to be installed first (network).
#
# Usage: scripts/demo-preview.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIXTURE="$ROOT/test-fixtures/vite-app"
PORT=5173

cd "$ROOT"

if [ ! -d "$FIXTURE/node_modules" ]; then
  echo "==> Installing fixture dependencies (bun install)"
  (cd "$FIXTURE" && bun install)
fi

WORKTREE="$(mktemp -d /tmp/ekatools-demo-preview-XXXXXX)"
cp -R "$FIXTURE/." "$WORKTREE/"
rm -rf "$WORKTREE/node_modules"
cp -R "$FIXTURE/node_modules" "$WORKTREE/node_modules"

echo "==> Preview fixture at $WORKTREE (URL: http://127.0.0.1:$PORT)"
echo "==> Manual steps: eka preview start --task <taskId>  (or use the UI Preview button)"

bun run --cwd packages/cli dev preview start --cwd "$WORKTREE" 2>/dev/null \
  || echo "==> (CLI preview not wired yet; start it via the UI or 'eka preview start --task <id>')"

echo "==> Waiting for the dev server..."
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/"; then
    echo "PASS: preview responds 200 at http://127.0.0.1:$PORT/"
    break
  fi
  sleep 1
done

if ! curl -fsS -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "FAIL: preview never became ready on port $PORT"
  exit 1
fi

echo "==> Stopping preview..."
bun run --cwd packages/cli dev preview stop 2>/dev/null || true

sleep 1
if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/" 2>/dev/null; then
  echo "FAIL: port $PORT still serving after stop (orphan process)"
  exit 1
fi

echo "PASS: no orphan process; port $PORT closed"
echo "Demo worktree left at $WORKTREE (safe to delete)"
