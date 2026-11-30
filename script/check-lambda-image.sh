#!/usr/bin/env bash
# Builds the lambda target of docker/Dockerfile, checks that neither the build
# toolchain the runtime interface client needs at install time nor Chromium
# reached the image, and starts the image against a mock Lambda Runtime API.
# Needs Docker on Linux and Node. Pushes nothing.
#
#   script/check-lambda-image.sh
#   LAMBDA_IMAGE=flagstage-core:lambda-local script/check-lambda-image.sh   # skip the build
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
image="${LAMBDA_IMAGE:-flagstage-core:lambda-check}"

if [[ -z "${LAMBDA_IMAGE:-}" ]]; then
  docker build -f "$root/docker/Dockerfile" --target lambda -t "$image" "$root"
fi

leftover="$(docker run --rm --entrypoint sh "$image" -c \
  'for tool in cmake make g++ gcc autoconf automake libtoolize; do command -v "$tool" || true; done')"
if [[ -n "$leftover" ]]; then
  echo "FAIL: the lambda image carries build tools:" >&2
  echo "$leftover" >&2
  exit 1
fi

chromium="$(docker run --rm --entrypoint sh "$image" -c \
  'find / -xdev -type f \( -name headless_shell -o -name chrome \) -print -quit 2>/dev/null || true')"
if [[ -n "$chromium" ]]; then
  echo "FAIL: the lambda image carries Chromium: $chromium" >&2
  exit 1
fi

node "$root/script/check-lambda-image.mjs" "$image"
