#!/bin/sh
# Original required CI commands; invoked inside the locked persistent checkout.
set -eu
# Python stdlib supplies an independent ZIP oracle and real PTY driver.
bun --version
timeout 120s bun install --prefer-offline --frozen-lockfile
timeout 60s bun run lint --threads=2
timeout 60s bun run build
timeout 120s bun test --timeout 15000
timeout 45s bun run test:single-core
