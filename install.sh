#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
case "${1:-}" in
  --rollback) exec /bin/bash "./Start Antigravity.command" --rollback ;;
  ""|--refresh) exec /bin/bash ./scripts/node.sh ./scripts/install.mjs "$@" ;;
  *) echo 'Usage: ./install.sh [--refresh | --rollback]' >&2; exit 2 ;;
esac
