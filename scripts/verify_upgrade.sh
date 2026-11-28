#!/bin/sh
# A disposable CI-only project. Never reuse an existing Compose project or volume.
set -eu
test "${STOCKPILOT_UPGRADE_ISOLATED:-}" = 1
base=99898c0da918d8da7bc5b927d02ad4d62a6677b6
root="$(pwd)"
previous="$(mktemp -d)"
project="stockpilot_upgrade_$(date +%s)_$$"
old() { docker compose --project-name "$project" --env-file "$previous/.env" -f "$previous/compose.yml" "$@"; }
new() { docker compose --project-name "$project" --env-file "$root/.env" -f "$root/compose.yml" "$@"; }
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    new logs --tail=100 db migrate api worker web >&2 || true
  fi
  new down -v --remove-orphans >&2 || true
  rm -f "$root/.upgrade-probe.json"
  git worktree remove --force "$previous" >&2 || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git worktree add --detach "$previous" "$base" >&2
cp "$previous/.env.example" "$previous/.env"
cp .env.example .env
# Keep the previous JWT signing key to verify the upgrade is compatible.
sed -i '/^JWT_SECRET=/d' .env
grep '^JWT_SECRET=' "$previous/.env" >> .env
old up -d --build --wait --wait-timeout 180 >&2
old exec -T api python -m app.seed >&2
# Create real pre-upgrade business state via the old HTTP API.
python scripts/upgrade_probe.py create
old stop api worker web >&2
fingerprint() {
  "$1" exec -T db sh -ec 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < scripts/recovery_full_fingerprint.sql
}
before="$(fingerprint old)"
# Retain PGDATA; recreate the project's network with reserved IP range.
old down --remove-orphans >&2
new up -d --build --wait --wait-timeout 180 >&2
new exec -T api python -m app.security_check >&2
after="$(fingerprint new)"
test "$before" = "$after"
python scripts/upgrade_probe.py verify
printf '{"status":"passed","from":"1.1.0","to":"1.2.0","volumePreserved":true,"businessFingerprintMatch":true,"oldSessionAccepted":true,"masterDataPreserved":true}\n'
