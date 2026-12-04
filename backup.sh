#!/usr/bin/env bash
# نسخة احتياطية منطقية لبيانات النظام (جداول public فقط). كلمات المرور فيها مشفّرة، والمفتاح غير موجود في النسخة.
# الاستخدام:  DATABASE_URL='postgresql://…' [BACKUP_PASSPHRASE=…] ./scripts/backup.sh [مجلد_الإخراج]
# DATABASE_URL: من Supabase → Project Settings → Database → Connection string (اختر Session pooler أو Direct).
set -euo pipefail
: "${DATABASE_URL:?اضبط DATABASE_URL}"
OUT="${1:-backups}"; mkdir -p "$OUT"
TS=$(date -u +%Y%m%dT%H%M%SZ)
F="$OUT/inventory-$TS.dump"
pg_dump "$DATABASE_URL" --schema=public --format=custom --no-owner --no-privileges \
  --exclude-table-data=public.rate_limits --file "$F"
# قائمة المستخدمين مقروءة (تُستخدم عند إعادة بناء مشروع Auth جديد)
psql "$DATABASE_URL" -Atc "\copy (select id,email,full_name,role,active,can_view_passwords from public.profiles order by created_at) to '$OUT/profiles-$TS.csv' csv header"
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  gpg --batch --yes --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" --symmetric --cipher-algo AES256 -o "$F.gpg" "$F"
  gpg --batch --yes --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" --symmetric --cipher-algo AES256 -o "$OUT/profiles-$TS.csv.gpg" "$OUT/profiles-$TS.csv"
  rm -f "$F" "$OUT/profiles-$TS.csv"
  F="$F.gpg"
fi
echo "تم: $F"
echo "تذكير: النسخة لا تحوي PASSWORD_ENCRYPTION_KEY. احتفظ بالمفتاح منفصلاً، فبدونه لا تُفكّ كلمات المرور."
