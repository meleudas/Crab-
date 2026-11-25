#!/usr/bin/env bash
# Нічний бекап Crab (фаза 10): supabase db dump (ролі + схема + дані) → tar.gz → опційно
# AES-256 (openssl, BACKUP_PASSPHRASE) → приватний бакет Storage `backups` (daily/…) + журнал
# (ops_record_backup → /healthz?deep=1) + ретеншн BACKUP_RETENTION_DAYS + heartbeat.
#
#   ops/backup/backup.sh                  # хмарна БД: SUPABASE_DB_URL (Session pooler, порт 5432)
#   ops/backup/backup.sh --local          # локальний стек `supabase start`
#   ops/backup/backup.sh --out FILE       # ще й зберегти архів локально
#   ops/backup/backup.sh --no-upload      # лише архів (для тренування відновлення)
#
# Потрібно для upload: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Див. docs/OPERATIONS.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
target=()
out=""
upload=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --local) target=(--local) ;;
    --out) out="$2"; shift ;;
    --no-upload) upload=0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
if [[ ${#target[@]} -eq 0 ]]; then
  : "${SUPABASE_DB_URL:?SUPABASE_DB_URL is not set (or pass --local)}"
  target=(--remote="$SUPABASE_DB_URL")
fi

cli() { (cd "$ROOT" && pnpm --silent --filter @crab/bot exec tsx src/ops/backup-cli.ts "$@"); }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fail() {
  echo "backup failed: $1" >&2
  if [[ $upload -eq 1 ]]; then cli fail "$1" || true; fi
  exit 1
}

cd "$ROOT"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$work/crab-$stamp"
dir="$work/crab-$stamp"
echo "dump roles/schema/data…"
pnpm exec supabase db dump "${target[@]}" --role-only -f "$dir/roles.sql" >/dev/null 2>"$work/err" || fail "roles: $(tail -1 "$work/err")"
pnpm exec supabase db dump "${target[@]}" -f "$dir/schema.sql" >/dev/null 2>"$work/err" || fail "schema: $(tail -1 "$work/err")"
pnpm exec supabase db dump "${target[@]}" --data-only --use-copy -f "$dir/data.sql" >/dev/null 2>"$work/err" || fail "data: $(tail -1 "$work/err")"
[[ -s "$dir/data.sql" ]] || fail "empty data dump"
cat >"$dir/manifest.json" <<JSON
{"created_at":"$stamp","git_sha":"$(git rev-parse --short HEAD 2>/dev/null || echo unknown)","tables":$(grep -c '^COPY ' "$dir/data.sql"),"format":"supabase-db-dump/v1"}
JSON

archive="$work/crab-$stamp.tar.gz"
tar -C "$work" -czf "$archive" "crab-$stamp"
flags=()
if [[ -n "${BACKUP_PASSPHRASE:-}" ]]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$archive" -out "$archive.enc"
  archive="$archive.enc"
  flags=(--encrypted)
else
  echo "warning: BACKUP_PASSPHRASE is not set — the archive is not encrypted (bucket is still private)" >&2
fi
echo "archive: $(basename "$archive") ($(wc -c <"$archive") bytes, $(grep -c '^COPY ' "$dir/data.sql") tables)"
if [[ -n "$out" ]]; then cp "$archive" "$out"; echo "saved: $out"; fi
if [[ $upload -eq 1 ]]; then cli upload "$archive" "${flags[@]}"; fi
