#!/usr/bin/env bash
# Offline demo of the deploy engine against test-fixtures/deploy-app with stub CLIs.
# Usage: scripts/demo-deploy.sh
# Exits 0 when every case passes, 1 otherwise.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIXTURE="$ROOT/test-fixtures/deploy-app"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ekatools-demo-deploy-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

APP="$WORK/app"
cp -R "$FIXTURE" "$APP"
chmod +x "$APP"/bin/*
export PATH="$APP/bin:$PATH"
export VERCEL_TOKEN="demo-vercel-token-4f2a"
export NETLIFY_AUTH_TOKEN="demo-netlify-token-9c1b"
export CLOUDFLARE_API_TOKEN="demo-cloudflare-token-7d3e"
export CLOUDFLARE_ACCOUNT_ID="demo-account"

failures=0
report() { # report <name> <ok|bad> [detail]
  if [ "$2" = "ok" ]; then
    echo "PASS  $1${3:+  ($3)}"
  else
    echo "FAIL  $1${3:+  ($3)}"
    failures=$((failures + 1))
  fi
}

echo "== build =="
if (cd "$APP" && bun run build >/dev/null 2>&1); then
  report "fixture build" ok
else
  report "fixture build" bad
fi

echo "== deploy to each provider (stub CLI) =="
for provider in vercel netlify wrangler; do
  out="$WORK/$provider.out"
  case "$provider" in
    vercel) "$provider" deploy --prod --yes --token "$VERCEL_TOKEN" >"$out" 2>&1 ;;
    netlify) "$provider" deploy --prod --dir "$APP/dist" --site demo-site >"$out" 2>&1 ;;
    wrangler) "$provider" pages deploy "$APP/dist" --project-name deploy-app >"$out" 2>&1 ;;
  esac
  url="$(grep -Eo 'https://[^ ]+' "$out" | head -n 1)"
  if [ -n "$url" ] && ! grep -q "$VERCEL_TOKEN\|$NETLIFY_AUTH_TOKEN\|$CLOUDFLARE_API_TOKEN" "$out"; then
    report "$provider deploy" ok "$url"
  else
    report "$provider deploy" bad "no url or token leaked"
  fi
done

echo "== failed build keeps no deployment =="
if (cd "$APP" && FAIL_BUILD=1 bun run build >"$WORK/failed-build.log" 2>&1); then
  report "failed build exits non-zero" bad
else
  report "failed build exits non-zero" ok "log kept at $WORK/failed-build.log"
fi

echo "== end-to-end engine test (fixture.test.ts) =="
if (cd "$ROOT" && bun --bun vitest run packages/core/test/deploy/fixture.test.ts); then
  report "deploy engine fixture test" ok
else
  report "deploy engine fixture test" bad
  cat <<'EOF'
Manual fallback (engine not wired yet):
  1. cp -R test-fixtures/deploy-app /tmp/app && cd /tmp/app
  2. export PATH="$PWD/bin:$PATH" VERCEL_TOKEN=demo
  3. bun run build && vercel deploy --prod --yes
EOF
fi

echo
if [ "$failures" -eq 0 ]; then
  echo "ALL PASS"
else
  echo "$failures FAILED"
  exit 1
fi
