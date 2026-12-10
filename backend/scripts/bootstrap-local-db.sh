#!/bin/sh

set -eu

: "${BUDG_API_PASSWORD:?BUDG_API_PASSWORD is required}"

container=${SUPABASE_DB_CONTAINER:-supabase_db_budg}
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

set -- \
  --username postgres \
  --dbname postgres \
  --set ON_ERROR_STOP=1 \
  --set "budg_api_password=$BUDG_API_PASSWORD"

if [ -n "${BUDG_MCP_PASSWORD:-}" ]; then
  set -- "$@" --set "budg_mcp_password=$BUDG_MCP_PASSWORD"
fi

docker exec -i "$container" psql "$@" < "$script_dir/bootstrap-runtime-role.sql"
