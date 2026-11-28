#!/bin/sh
set -eu
test "${STOCKPILOT_PRODUCTION_TEST_ISOLATED:-}" = 1
project="stockpilot_production_$(date +%s)_$$"
tls="$(mktemp -d)"
envfile="$(mktemp)"
umask 077
compose() { docker compose -p "$project" --env-file "$envfile" -f compose.yml -f compose.production.yml "$@"; }
cleanup() {
  compose down -v --remove-orphans >&2 || true
  rm -rf "$tls"
  rm -f "$envfile"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
owner="$(openssl rand -hex 32)"
app="$(openssl rand -hex 32)"
jwt="$(openssl rand -hex 48)"
admin="$(openssl rand -hex 24)"
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 1 -keyout "$tls/privkey.pem" -out "$tls/fullchain.pem" -subj /CN=localhost -addext subjectAltName=DNS:localhost >/dev/null 2>&1
cat > "$envfile" <<ENV
POSTGRES_DB=stockpilot
POSTGRES_USER=stockpilot
POSTGRES_PASSWORD=$owner
APP_DB_USER=stockpilot_app
APP_DB_PASSWORD=$app
DATABASE_URL=postgresql://stockpilot_app:$app@db:5432/stockpilot
JWT_SECRET=$jwt
STOCKPILOT_ENV=production
CORS_ORIGINS=https://localhost
DEMO_PASSWORD=
TRUSTED_PROXY_CIDRS=172.29.250.2/32
STOCKPILOT_TLS_HOST=localhost
STOCKPILOT_TLS_DIR=$tls
ENV
compose config -q
compose up -d --build --wait --wait-timeout 180 >&2
compose exec -T api python -m app.security_check >&2
# No production demo seeding, and exactly one initial administrator.
if compose exec -T api python -m app.seed >/dev/null 2>&1; then exit 1; fi
bootstrap() {
  printf '%s\n' "$admin" | compose exec -T -e STOCKPILOT_BOOTSTRAP_ADMIN_EMAIL=initial@example.test \
    -e STOCKPILOT_BOOTSTRAP_ADMIN_NAME=Administrator api python -m app.bootstrap_admin --password-stdin
}
bootstrap >&2
if bootstrap >/dev/null 2>&1; then echo "Repeated bootstrap accepted" >&2; exit 1; fi
test "$(curl -s -o /dev/null -w '%{http_code}' http://localhost/health/ready)" = 308
curl --cacert "$tls/fullchain.pem" -fsS https://localhost/health/ready >&2
curl --cacert "$tls/fullchain.pem" -fsSI https://localhost/ | grep -qi 'strict-transport-security: max-age=31536000'
printf '{"email":"initial@example.test","password":"%s"}' "$admin" | curl --cacert "$tls/fullchain.pem" -fsS -X POST -H 'Content-Type: application/json' --data-binary @- https://localhost/api/v1/auth/login | python -c 'import json,sys; assert json.load(sys.stdin)["accessToken"]'
printf '{"status":"passed","https":true,"httpRedirect":true,"bootstrapOneTime":true,"demoSeedRejected":true,"restrictedRole":true}\n'
