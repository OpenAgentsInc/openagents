#!/usr/bin/env bash
# Programmatic launcher for Sovereign Agent deployment, Share 2 Policy/Treasury Signer,
# NIP-90 Paid Compute DVM, and zero-disk stateless Runner (#14724, #14725, #14726).
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
exec node --experimental-strip-types --no-warnings "$repo/packages/agent/bin/oa-sovereign.ts" "$@"
