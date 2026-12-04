#!/usr/bin/env bash
# اختبار تزامن حقيقي: جلسات متوازية على نفس قاعدة الاختبار (بعد run_db_tests.sh)
set -u
P="psql -q -At ${PGHOST:+-h $PGHOST} ${PGPORT:+-p $PGPORT} ${PGUSER:+-U $PGUSER} -d ${TESTDB:-inv_test}"
S1=00000000-0000-0000-0000-000000000001; S2=00000000-0000-0000-0000-000000000002
$P -c "select public.admin_update_profile('$S1'::uuid,null,null,true)" >/dev/null 2>&1   # لا شيء: تأكد أن S1 مفعّل
as() { echo "select set_config('request.jwt.claims','{\"sub\":\"$1\",\"role\":\"authenticated\"}',false); set role authenticated;"; }

BEFORE_G=$($P -c "select count(*) from public.account_groups"); BEFORE_C=$($P -c "select count(*) from public.account_copies")
# 1) 4 جلسات متوازية × 40 حساباً
for u in $S1 $S2 $S1 $S2; do
  ( { as $u; echo "select count(public.create_account_group('c@x','l',null,'مشحون',null,null,'t',null,'',null)) from generate_series(1,40);"; } | $P > /tmp/claude-0/-home-claude/8ee76db2-a978-5769-ac38-0a10eb0f1c1c/scratchpad/conc_$RANDOM.out 2>&1 ) &
done
wait
AFTER_G=$($P -c "select count(*) from public.account_groups"); AFTER_C=$($P -c "select count(*) from public.account_copies")
BAD=$($P -c "select count(*) from (select group_id from public.account_copies group by group_id having count(*)<>4) x")
DUP=$($P -c "select count(*) - count(distinct id) from public.account_copies")
echo "حسابات جديدة: $((AFTER_G-BEFORE_G)) (المتوقع 160) | نسخ جديدة: $((AFTER_C-BEFORE_C)) (المتوقع 640) | حسابات نسخها ≠ 4: $BAD | معرّفات مكررة: $DUP"
OK1=0; [ $((AFTER_G-BEFORE_G)) = 160 ] && [ $((AFTER_C-BEFORE_C)) = 640 ] && [ "$BAD" = 0 ] && [ "$DUP" = 0 ] && OK1=1

# 2) سباق تعديل نفس النسخة بنفس رقم الإصدار: يفوز واحد فقط، ويفشل الآخر بـ PT409
WIN=0; LOSE=0; OTHER=0
for i in $(seq 1 12); do
  CID=$($P -c "select id from public.account_copies order by id desc limit 1 offset $i")
  VER=$($P -c "select version from public.account_copies where id=$CID")
  T=/tmp/claude-0/-home-claude/8ee76db2-a978-5769-ac38-0a10eb0f1c1c/scratchpad
  ( { as $S1; echo "select public.set_copy_status($CID,'محجوز',$VER);"; } | $P > $T/r1.out 2>&1 ) &
  ( { as $S2; echo "select public.set_copy_status($CID,'مباع',$VER);"; } | $P > $T/r2.out 2>&1 ) &
  wait
  OKN=$(cat $T/r1.out $T/r2.out | grep -c '"version"')
  CONF=$(cat $T/r1.out $T/r2.out | grep -c 'version_conflict')
  if [ "$OKN" = 1 ] && [ "$CONF" = 1 ]; then WIN=$((WIN+1)); else OTHER=$((OTHER+1)); fi
done
echo "سباق التعديل: $WIN جولة انتهت بفائز واحد وخاسر واحد من 12 | جولات شاذة: $OTHER"
OK2=0; [ "$WIN" = 12 ] && OK2=1
[ $OK1 = 1 ] && [ $OK2 = 1 ] && echo "نجح اختبار التزامن" || { echo "فشل اختبار التزامن"; exit 1; }
