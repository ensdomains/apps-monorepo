#!/bin/sh
# Entrypoint for the avatar-worker container (github.com/ensdomains/ens-avatar-worker,
# cloned and pinned at build time, see ../Dockerfile.avatar-worker).
#
# A Worker only sees vars it is given through wrangler config or `.dev.vars`,
# not this shell's environment, so write `.dev.vars` from the container's
# environment and hand off to wrangler. R2 buckets are local (Miniflare) and
# start empty on every container start.
set -eu

cat > .dev.vars <<EOF
WEB3_ENDPOINT_MAP=${WEB3_ENDPOINT_MAP}
EOF

export WRANGLER_SEND_METRICS=false
exec pnpm exec wrangler dev --ip 0.0.0.0 --port 8788
