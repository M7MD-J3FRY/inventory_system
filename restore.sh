#!/usr/bin/env bash
# استعادة بيانات النظام من نسخة .dump إلى قاعدة تحوي الهيكل (الهجرات 001–003 مطبّقة) ومستخدمي Auth أنفسهم.
# الاستخدام:  TARGET_DATABASE_URL='postgresql://…' ./scripts/restore.sh ملف.dump [--allow-overwrite]
# افتراضياً: يرفض إن وُجدت بيانات في الهدف (لا يحذف ولا يستبدل شيئاً). --allow-overwrite يمسح بيانات النظام أولاً بعد تأكيد صريح.
set -euo pipefail
: "${TARGET_DATABASE_URL:?اضبط TARGET_DATABASE_URL}"
DUMP="${1:?مرّر مسار ملف .dump (فُك تشفير .gpg أولاً: gpg -d ملف.gpg > ملف.dump)}"
T="$TARGET_DATABASE_URL"; TABLES="public.profiles, public.people, public.activity_log, public.account_groups, public.account_copies, public.account_group_secrets"
for t in account_groups people activity_log; do
  n=$(psql "$T" -Atc "select count(*) from public.$t")
  if [ "$n" != "0" ]; then
    if [ "${2:-}" != "--allow-overwrite" ]; then echo "رُفض: الجدول $t فيه $n صف. لن أستبدل بيانات موجودة. (استخدم --allow-overwrite عن قصد)"; exit 1; fi
  fi
done
if [ "${2:-}" = "--allow-overwrite" ]; then
  read -r -p "سيُمسح محتوى النظام الحالي ويُستبدل بالنسخة. اكتب YES للمتابعة: " a; [ "$a" = "YES" ] || { echo "أُلغي"; exit 1; }
  psql "$T" -v ON_ERROR_STOP=1 -c "truncate $TABLES restart identity cascade"
fi
# تعطيل مشغّلات المستخدم فقط (لا تُكرَّر أسطر السجل ولا تتغيّر الإصدارات)، ثم إعادة تفعيلها
for t in people account_groups account_copies profiles; do psql "$T" -v ON_ERROR_STOP=1 -qc "alter table public.$t disable trigger user"; done
trap 'for t in people account_groups account_copies profiles; do psql "$T" -qc "alter table public.$t enable trigger user"; done' EXIT
# تحميل الجداول بترتيب يحترم المفاتيح الأجنبية، كله في معاملة واحدة (إما ينجح كاملاً أو لا يتغير شيء)، ثم ضبط عدّادات الأرقام
{
  for t in profiles people account_groups account_copies account_group_secrets activity_log; do
    pg_restore --data-only -n public -t "$t" -f - "$DUMP"
  done
  echo "select setval(pg_get_serial_sequence('public.account_groups','id'), greatest((select coalesce(max(id),1) from public.account_groups),1));"
  echo "select setval(pg_get_serial_sequence('public.account_copies','id'), greatest((select coalesce(max(id),1) from public.account_copies),1));"
  echo "select setval(pg_get_serial_sequence('public.activity_log','id'), greatest((select coalesce(max(id),1) from public.activity_log),1));"
} | psql "$T" -q -v ON_ERROR_STOP=1 --single-transaction -o /dev/null
echo "تمت الاستعادة. تحقق:"
psql "$T" -Atc "select 'account_groups='||count(*) from public.account_groups union all select 'account_copies='||count(*) from public.account_copies union all select 'secrets='||count(*) from public.account_group_secrets union all select 'people='||count(*) from public.people union all select 'log='||count(*) from public.activity_log union all select 'profiles='||count(*) from public.profiles"
