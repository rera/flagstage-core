#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${WEB_SMOKE_DATABASE_URL:?Set WEB_SMOKE_DATABASE_URL to a disposable local Postgres database}"
node -e 'if (process.platform !== "linux" || process.arch !== "arm64" || !process.version.startsWith("v24.") || !process.report.getReport().header.glibcVersionRuntime) throw Error("Use Node 24 on Arm64 Linux with glibc")'
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stage=$work/package
web=apps/web
mkdir -p dist
rm -f dist/web.zip
rm -rf "$web/.next"
NEXT_TELEMETRY_DISABLED=1 pnpm --filter @flagstage/web build
# Next can trace the entire source tree, including tests and local state.
standalone="$web/.next/standalone"
mkdir -p "$stage/$web"
cp -a "$standalone/node_modules" "$stage/"
cp -a "$standalone/$web"/{.next,server.js,package.json,node_modules} "$stage/$web/"
cp -a "$web/.next/static" "$stage/$web/.next/"
cp -a "$web/public" packages/db/drizzle "$stage/$web/"
cp -a brand flagstage.config.json docker/certs "$stage/"
# Bundle only the pre-start dependencies. Next supplies its own traced modules.
pnpm exec esbuild script/web-entry.mjs --platform=node --target=node24 --bundle \
  --external:./apps/web/server.js --outfile="$stage/index.js"
(
  cd "$stage"
  find . -name '.env*' -delete
  zip -qyr ../web.zip .
)
unzip -q "$work/web.zip" -d "$work/check"
node script/smoke-web.mjs "$work/check"
mv "$work/web.zip" dist/web.zip
