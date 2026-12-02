#!/bin/sh
# Starts Zettra as the unprivileged `node` user (uid 1000). Started as root (the default), it
# first hands /data (and the inbox folder itself) to that user — volumes from older images are
# root-owned — and then drops privileges for good. Started as non-root it just runs.
set -e
if [ "$(id -u)" = "0" ]; then
  data="${DATA_DIR:-/data}"
  if [ -d "$data" ] && [ "$(find "$data" ! -user node -print -quit 2>/dev/null)" ]; then
    chown -R node:node "$data"
  fi
  # The drop box: only the folder itself and Zettra's own .processed archive, never the files
  # someone dropped (they stay theirs; reading them needs no ownership).
  inbox="${INBOX_DIR:-}"
  if [ -n "$inbox" ] && [ -d "$inbox" ]; then
    chown node:node "$inbox" 2>/dev/null || echo "[entrypoint] note: cannot chown $inbox; make it writable for uid 1000"
    [ -d "$inbox/.processed" ] && chown -R node:node "$inbox/.processed" 2>/dev/null || true
  fi
  exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all --bounding-set=-all -- "$@"
fi
exec "$@"
