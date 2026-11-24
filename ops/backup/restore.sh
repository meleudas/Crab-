#!/usr/bin/env bash
# Відновлення з бекапу (фаза 10). Два режими:
#   --mode data (типово): БД із тими самими міграціями (локально після `supabase db reset`, у хмарі —
#     після `supabase db push`). Таблиці з дампу очищаються (TRUNCATE … CASCADE) і заливаються
#     з data.sql — в одній транзакції, із session_replication_role = replica (тригери не спрацьовують).
#   --mode full: новий порожній проєкт Supabase — roles.sql + schema.sql + data.sql
#     (команда з документації Supabase «Backup and restore using the CLI»).
#
#   ops/backup/restore.sh --archive FILE --db-url URL [--mode data|full] --yes
#   ops/backup/restore.sh --from-storage latest|crab-…tar.gz[.enc] --db-url URL --yes
# Зашифрований архів (.enc) розшифровується BACKUP_PASSPHRASE. Для --from-storage: SUPABASE_URL,
# SUPABASE_SERVICE_ROLE_KEY (проєкт, де лежать бекапи). Див. docs/OPERATIONS.md → «Відновлення».
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
archive=""
from=""
db_url=""
mode="data"
yes=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --archive) archive="$2"; shift ;;
    --from-storage) from="$2"; shift ;;
    --db-url) db_url="$2"; shift ;;
    --mode) mode="$2"; shift ;;
    --yes) yes=1 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
[[ -n "$db_url" ]] || { echo "--db-url is required" >&2; exit 2; }
[[ "$mode" == data || "$mode" == full ]] || { echo "--mode data|full" >&2; exit 2; }
[[ $yes -eq 1 ]] || { echo "this overwrites data in the target database; re-run with --yes" >&2; exit 2; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if [[ -n "$from" ]]; then
  name="$(basename "$from")"
  [[ "$from" == latest ]] && name="latest.bin"
  archive="$work/$name"
  path="$(cd "$ROOT" && pnpm --silent --filter @crab/bot exec tsx src/ops/backup-cli.ts download "$from" "$archive")"
  echo "downloaded: $path"
  [[ "$path" == *.enc ]] && mv "$archive" "$work/a.tar.gz.enc" && archive="$work/a.tar.gz.enc"
fi
[[ -f "$archive" ]] || { echo "archive not found: $archive" >&2; exit 2; }
if [[ "$archive" == *.enc ]]; then
  : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required for an encrypted archive}"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$archive" -out "$work/a.tar.gz"
  archive="$work/a.tar.gz"
fi
tar -C "$work" -xzf "$archive"
dir="$(find "$work" -mindepth 1 -maxdepth 1 -type d -name 'crab-*' | head -1)"
[[ -n "$dir" && -s "$dir/data.sql" ]] || { echo "invalid archive: data.sql missing" >&2; exit 1; }
echo "backup: $(cat "$dir/manifest.json" 2>/dev/null || echo '{}')"

if [[ "$mode" == full ]]; then
  psql "$db_url" --single-transaction --variable ON_ERROR_STOP=1 \
    --file "$dir/roles.sql" --file "$dir/schema.sql" \
    --command 'SET session_replication_role = replica' --file "$dir/data.sql"
else
  # Лише дані застосунку: auth, public, private + метадані Storage (buckets, objects). Службові
  # таблиці Storage/Functions належать сервісам Supabase і в режимі data не чіпаються.
  keep='^"(auth|public|private)"[.]|^"storage"[.]"(buckets|objects)"$'
  awk -v keep="$keep" '
    /^COPY / { copying = 1; take = ($2 ~ keep); if (take) print; next }
    copying && /^\\\.$/ { copying = 0; if (take) print; next }
    copying { if (take) print; next }
    { print }
  ' "$dir/data.sql" >"$work/data.app.sql"
  tables="$(grep -E '^COPY ' "$work/data.app.sql" | awk '{print $2}' | paste -sd, -)"
  [[ -n "$tables" ]] || { echo "no tables in data.sql" >&2; exit 1; }
  {
    echo "SET session_replication_role = replica;"
    echo "TRUNCATE TABLE $tables CASCADE;"
    cat "$work/data.app.sql"
  } >"$work/restore.sql"
  echo "restoring $(grep -c '^COPY ' "$work/data.app.sql") tables (auth, public, private, storage metadata)"
  psql "$db_url" --single-transaction --variable ON_ERROR_STOP=1 --quiet --file "$work/restore.sql" >/dev/null
fi
echo "restored ($mode) into target database"
