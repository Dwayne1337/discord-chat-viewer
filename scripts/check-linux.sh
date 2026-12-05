#!/bin/sh
# Local Linux reproduction; read-only checkout, disposable dependency installation.
set -eu
cd "$(dirname "$0")/.."
docker run --rm --cpus=2 --memory=2g \
  -v "$PWD:/source:ro" \
  mirror.gcr.io/oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e \
  sh -ec '
    mkdir /tmp/work
    tar -C /source --exclude=node_modules --exclude=.git -cf - . | tar -C /tmp/work -xf -
    cd /tmp/work
    timeout 120s sh -ec "apt-get update -qq && apt-get install -y --no-install-recommends python3"
    timeout 120s bun install --frozen-lockfile
    timeout 60s bun run lint --threads=2
    timeout 60s bun run build
    TZ=UTC NO_COLOR=1 timeout 120s bun test --timeout 15000
  '
