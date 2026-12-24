#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: scripts/smoke-binary.sh <path-to-eka>" >&2
  exit 2
fi

binary_dir="$(cd "$(dirname "$1")" && pwd)"
binary="${binary_dir}/$(basename "$1")"
if [ ! -x "$binary" ]; then
  echo "error: binary is not executable: $binary" >&2
  exit 1
fi

version="$("$binary" --version)"
echo "Binary version: ${version}"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/ekatools-smoke.XXXXXX")"
port="${EKA_SMOKE_PORT:-4399}"
pid=""

cleanup() {
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

(cd "$tmp_dir" && exec "$binary" open --no-open --port "$port" >"$tmp_dir/server.log" 2>&1) &
pid=$!

for _ in $(seq 1 40); do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "error: eka open exited before serving the web UI" >&2
    cat "$tmp_dir/server.log" >&2
    exit 1
  fi

  if body="$(curl -fsS "http://127.0.0.1:${port}/" 2>/dev/null)"; then
    if grep -q '<div id="root"></div>' <<<"$body"; then
      asset="$(grep -o 'src="/assets/[^"]*\.js"' <<<"$body" | head -n 1 | sed 's/^src="//; s/"$//' || true)"
      if [ -n "$asset" ]; then
        curl -fsS -o /dev/null "http://127.0.0.1:${port}${asset}"
      fi
      echo "Embedded web UI served at / (asset ${asset:-none})"
      exit 0
    fi
  fi
  sleep 0.5
done

echo "error: embedded web UI was not served" >&2
cat "$tmp_dir/server.log" >&2
exit 1
