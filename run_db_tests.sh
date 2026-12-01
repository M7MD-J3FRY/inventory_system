#!/usr/bin/env bash
# يشغّل اختبارات قاعدة البيانات كاملة على Postgres محلي (للتطوير فقط، لا على Supabase الحقيقي).
# الاستخدام: PGHOST=/path/to/socket PGPORT=54329 PGUSER=postgres ./supabase/tests/run_db_tests.sh
set -u
cd "$(dirname "$0")/../.."
P="psql -q ${PGHOST:+-h $PGHOST} ${PGPORT:+-p $PGPORT} ${PGUSER:+-U $PGUSER}"
DB=${TESTDB:-inv_test}
$P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
for f in supabase/tests/00_stub_supabase.sql supabase/migrations/00*.sql; do
  $P -v ON_ERROR_STOP=1 -d $DB -f "$f" 2>&1 | grep -iE "error|fatal" && { echo "فشل تطبيق $f"; exit 1; }
done
OUT=$($P -d $DB -f supabase/tests/10_rls_tests.sql 2>&1)
echo "$OUT" | grep -E "^ (PASS|FAIL)|ERROR"
FAILED=$($P -d $DB -Atc "select count(*) from t.results where not ok")
TOTAL=$($P -d $DB -Atc "select count(*) from t.results")
echo "---- النتيجة: $((TOTAL-FAILED)) نجح من $TOTAL"
[ "$TOTAL" -gt 0 ] && [ "$FAILED" = "0" ] && ! echo "$OUT" | grep -q "ERROR"
