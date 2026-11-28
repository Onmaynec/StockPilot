#!/bin/sh
# Run all restart-safe schema migrations under the owner account, then configure app grants.
set -eu
if [ "$PGUSER" = "$APP_DB_USER" ]; then
  echo "Application and migration database users must be different." >&2
  exit 1
fi
if [ "${STOCKPILOT_ENV:-development}" = production ]; then
  for password in "$PGPASSWORD" "$APP_DB_PASSWORD"; do
    if [ "${#password}" -lt 24 ]; then
      echo "Production requires generated database passwords (24+ characters)." >&2
      exit 1
    fi
    case "$(printf '%s' "$password" | tr '[:upper:]' '[:lower:]')" in
      *change_me*|*local_*|*replace_with*|*demo*|*password*) echo "Unsafe production database password." >&2; exit 1;;
    esac
  done
  if [ "$PGPASSWORD" = "$APP_DB_PASSWORD" ]; then
    echo "Production database passwords must differ." >&2
    exit 1
  fi
fi
psql -v ON_ERROR_STOP=1 -f /migrations/002_sessions.sql
psql -v ON_ERROR_STOP=1 -f /migrations/003_inventory.sql
psql -v ON_ERROR_STOP=1 -f /migrations/004_rate_limits.sql
psql -v ON_ERROR_STOP=1 -f /migrations/005_catalog_search.sql
psql -v ON_ERROR_STOP=1 -f /migrations/006_live_balances.sql
psql -v ON_ERROR_STOP=1 -f /migrations/007_master_data.sql
psql -v ON_ERROR_STOP=1 -v app_user="$APP_DB_USER" -v app_password="$APP_DB_PASSWORD" -f /setup/db_roles.sql
