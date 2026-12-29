#!/bin/sh
exec node "$(dirname "$0")/../../../verify/explorer.ts" doctor "$@"
