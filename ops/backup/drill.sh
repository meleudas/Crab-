#!/usr/bin/env bash
# Тренування відновлення (CI, job db; локально — після `supabase start`):
# дані → бекап (зашифрований) → upload у бакет backups → download latest → `supabase db reset`
# (втрата даних) → restore.sh → ті самі кількості рядків і вхід тим самим паролем.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
eval "$(pnpm exec supabase status -o env 2>/dev/null | grep -E '^(API_URL|DB_URL|ANON_KEY|SERVICE_ROLE_KEY)=')"
export SUPABASE_URL="$API_URL" SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY"
export BACKUP_PASSPHRASE="${BACKUP_PASSPHRASE:-drill-$(openssl rand -hex 8)}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

counts() {
  psql "$DB_URL" -At -c "select string_agg(t || '=' || n, ' ' order by t) from (
    select 'auth.users' t, count(*) n from auth.users union all
    select 'households', count(*) from public.households union all
    select 'transactions', count(*) from public.transactions union all
    select 'accounts', count(*) from public.accounts union all
    select 'categories', count(*) from public.categories union all
    select 'llm_calls', count(*) from public.llm_calls union all
    select 'advisor_messages', count(*) from public.advisor_messages union all
    select 'jobs', count(*) from private.jobs) x"
}

email="drill-$(date +%s)@example.test"
password="drill-$(openssl rand -hex 6)"
curl -fsS -X POST "$API_URL/auth/v1/admin/users" -H "apikey: $SERVICE_ROLE_KEY" \
  -H "authorization: Bearer $SERVICE_ROLE_KEY" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"$password\",\"email_confirm\":true}" >/dev/null
signin() {
  curl -fsS -o /dev/null -w '%{http_code}' -X POST "$API_URL/auth/v1/token?grant_type=password" \
    -H "apikey: $ANON_KEY" -H 'content-type: application/json' \
    -d "{\"email\":\"$email\",\"password\":\"$password\"}"
}

before="$(counts)"
echo "before:   $before"
ops/backup/backup.sh --local
pnpm --silent --filter @crab/bot exec tsx src/ops/backup-cli.ts download latest "$work/latest.tar.gz.enc" >/dev/null
echo "downloaded latest from bucket backups ($(wc -c <"$work/latest.tar.gz.enc") bytes)"
psql "$DB_URL" -At -c "select 'journal: ' || status || ' ' || object_path from private.backup_runs order by id desc limit 1"

echo "simulating data loss: supabase db reset"
pnpm exec supabase db reset >/dev/null 2>&1
echo "after reset: $(counts)"

ops/backup/restore.sh --archive "$work/latest.tar.gz.enc" --db-url "$DB_URL" --yes
after="$(counts)"
echo "restored: $after"
[[ "$before" == "$after" ]] || { echo "row counts differ after restore" >&2; exit 1; }
code="$(signin)"
[[ "$code" == 200 ]] || { echo "sign-in after restore failed: HTTP $code" >&2; exit 1; }
echo "sign-in after restore: HTTP $code"
echo "restore drill OK"
