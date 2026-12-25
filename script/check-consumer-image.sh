#!/usr/bin/env bash
# Builds the core image, builds examples/consumer-image on top of it, boots that
# overlay against Postgres, and checks that the overlay's config, brand logo, and
# config-loaded plugin are the ones in use, and that it can start Chromium for
# imports. Needs Docker. Pushes nothing.
#
#   script/check-consumer-image.sh
#   CORE_IMAGE=flagstage-core:local script/check-consumer-image.sh   # skip the core build
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
example="$root/examples/consumer-image"
core="${CORE_IMAGE:-flagstage-core:overlay-check}"
consumer="flagstage-consumer:overlay-check"
network="flagstage-overlay-check"
port="${OVERLAY_PORT:-3200}"

cleanup() {
  docker rm -f "$network-web" "$network-db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

fail() {
  echo "FAIL: $1" >&2
  docker logs "$network-web" 2>&1 | tail -n 60 >&2 || true
  exit 1
}

if [[ -z "${CORE_IMAGE:-}" ]]; then
  docker build -f "$root/docker/Dockerfile" -t "$core" "$root"
fi
docker build --build-arg CORE_IMAGE="$core" -t "$consumer" "$example"

# Imports render pages in Chromium, so the image the import task runs must start it.
rendered="$(docker run --rm --entrypoint node "$consumer" -e \
  'require("/app/node_modules/playwright-core").chromium.launch({ chromiumSandbox: false }).then(async (browser) => { const page = await browser.newPage(); await page.setContent("<p>rendered</p>"); console.log(await page.textContent("p")); await browser.close(); })' \
  2>&1)" || fail "Chromium did not start in the overlay: $rendered"
[[ "$rendered" == "rendered" ]] || fail "Chromium did not render a page in the overlay: $rendered"

if docker build -t flagstage-consumer:no-base "$example" >/dev/null 2>&1; then
  fail "a build without CORE_IMAGE should have been refused"
fi

docker network create "$network" >/dev/null
docker run -d --name "$network-db" --network "$network" \
  -e POSTGRES_USER=flagstage -e POSTGRES_PASSWORD=flagstage -e POSTGRES_DB=flagstage \
  postgres:17-alpine >/dev/null
for _ in $(seq 1 60); do
  docker exec "$network-db" pg_isready -U flagstage -d flagstage >/dev/null 2>&1 && break
  sleep 1
done

docker run -d --name "$network-web" --network "$network" -p "127.0.0.1:${port}:3000" \
  -e DATABASE_URL="postgres://flagstage:flagstage@$network-db:5432/flagstage" \
  -e BETTER_AUTH_SECRET=overlay-check-secret-that-is-long-enough \
  -e APP_URL="http://127.0.0.1:${port}" \
  -e STORAGE_DRIVER=fs -e FS_STORAGE_DIR=/tmp/flagstage-data \
  -e HOSTMAP_DRIVER=fs -e DOMAINS_DRIVER=none \
  -e NODE_ENV=production \
  "$consumer" web >/dev/null

for _ in $(seq 1 120); do
  curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null || fail "the overlay did not become healthy"

logo="$(mktemp)"
curl -fsS "http://127.0.0.1:${port}/brand/logo" -o "$logo" || fail "the brand logo was not served"
cmp -s "$logo" "$example/brand/logo.svg" || fail "the served logo is not the overlay logo"
rm -f "$logo"

logs="$(docker logs "$network-web" 2>&1)"
grep -q '"site plugins loaded"' <<<"$logs" || fail "the config-listed plugin did not load"
grep -q 'acme-banner' <<<"$logs" || fail "the loaded plugin is not acme-banner"
grep -q '/consumer/flagstage.config.json' <<<"$logs" || fail "the overlay config was not the one read"
if grep -q 'site plugins did not load' <<<"$logs"; then fail "a plugin failed to load"; fi

# The same image must publish and reconcile schedules after the web process exits.
docker stop "$network-web" >/dev/null
docker run --rm --entrypoint sh "$consumer" -ec '
  command -v opencode
  test -s /app/skills/site-edit/SKILL.md
  test -s /app/dist/publish.mjs
'
docker run --rm --network "$network" \
  -e DATABASE_URL="postgres://flagstage:flagstage@$network-db:5432/flagstage" \
  -e BETTER_AUTH_SECRET=overlay-check-secret-that-is-long-enough \
  -e APP_URL="http://127.0.0.1:${port}" \
  -e FS_STORAGE_DIR=/tmp/flagstage-data -e MAINTENANCE_TASK=1 \
  "$consumer" publish

echo "OK: the overlay serves its own config, brand logo, and plugin"
