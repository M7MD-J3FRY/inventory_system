-- اختبارات الصلاحيات و RLS و RPC. تعمل على Postgres محلي بعد 00_stub + الترحيلات الثلاثة.
\set ON_ERROR_STOP 0
drop schema if exists t cascade;
create schema t;
create table t.results(n serial, name text, ok boolean, detail text);

create function t.check(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t.results(name, ok, detail) values (p_name, coalesce(p_ok,false), p_detail) $$;

-- ينفّذ أمراً بهوية دور/مستخدم معيّن، ويعيد 'ok' أو 'SQLSTATE:message'
create function t.run(p_sql text, p_uid uuid default null, p_role text default 'authenticated') returns text
language plpgsql as $$
declare r text;
begin
  begin
    perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
    execute format('set local role %I', p_role);
    execute p_sql;
    r := 'ok';
  exception when others then
    r := sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

-- ينفّذ استعلاماً يعيد قيمة واحدة
create function t.val(p_sql text, p_uid uuid default null, p_role text default 'authenticated') returns text
language plpgsql as $$
declare r text;
begin
  begin
    perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
    execute format('set local role %I', p_role);
    execute p_sql into r;
  exception when others then
    r := 'ERR ' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

-- ---- المستخدمون ----
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000000000a','admin@x.test'),
 ('00000000-0000-0000-0000-000000000001','s1@x.test'),
 ('00000000-0000-0000-0000-000000000002','s2@x.test'),
 ('00000000-0000-0000-0000-000000000003','inactive@x.test'),
 ('00000000-0000-0000-0000-000000000004','noprofile@x.test'),
 ('00000000-0000-0000-0000-000000000005','newbie@x.test');
insert into public.profiles(id,full_name,email,role,active,can_view_passwords) values
 ('00000000-0000-0000-0000-00000000000a','المدير','admin@x.test','admin',true,false),
 ('00000000-0000-0000-0000-000000000001','موظف واحد','s1@x.test','staff',true,false),
 ('00000000-0000-0000-0000-000000000002','موظف اثنان','s2@x.test','staff',true,true),
 ('00000000-0000-0000-0000-000000000003','موظف موقوف','inactive@x.test','staff',false,true);

select set_config('t.A',  '00000000-0000-0000-0000-00000000000a', false);
select set_config('t.S1', '00000000-0000-0000-0000-000000000001', false);
select set_config('t.S2', '00000000-0000-0000-0000-000000000002', false);
select set_config('t.I',  '00000000-0000-0000-0000-000000000003', false);
select set_config('t.N',  '00000000-0000-0000-0000-000000000004', false);
select set_config('t.U',  '00000000-0000-0000-0000-000000000005', false);

do $$
declare
  A uuid := current_setting('t.A')::uuid; S1 uuid := current_setting('t.S1')::uuid; S2 uuid := current_setting('t.S2')::uuid;
  I uuid := current_setting('t.I')::uuid; N uuid := current_setting('t.N')::uuid; U uuid := current_setting('t.U')::uuid;
  r text; v text; gid bigint; ver int; cid bigint; cver int; tbl text;
  create_sql text := $q$select public.create_account_group('a@b.c','login1','v1:ENC1','مشحون','2026-11-01','2026-12-01','tester','2026-11-01','ملاحظة',array['جاهز','جاهز','محجوز','جاهز'])$q$;
begin
  -- ===== A) مستخدم غير مسجّل (anon) =====
  foreach tbl in array array['profiles','account_groups','account_copies','account_group_secrets','people','activity_log'] loop
    r := t.run('select * from public.'||tbl||' limit 1', null, 'anon');
    perform t.check('anon لا يقرأ '||tbl, r like '42501%', r);
  end loop;
  r := t.run(create_sql, null, 'anon');                      perform t.check('anon لا ينشئ حساباً (RPC)', r like '42501%', r);
  r := t.run('select public.get_password_enc(1)', null, 'anon'); perform t.check('anon لا يطلب كلمة مرور', r like '42501%', r);
  r := t.run('select public.admin_update_profile('''||S1||''',null,''admin'',null)', null, 'anon'); perform t.check('anon لا يدير المستخدمين', r like '42501%', r);

  -- ===== بيانات أولية بهوية موظف =====
  v := t.val(create_sql, S1);
  perform t.check('S1 ينشئ حساباً بنجاح', v not like 'ERR%', left(v,200));
  gid := (v::jsonb -> 'group' ->> 'id')::bigint;  ver := (v::jsonb -> 'group' ->> 'version')::int;
  perform t.check('أُنشئت 4 نسخ بالتوزيع PS4×2 وPS5×2',
    (select string_agg(device||copy_no::text, ',' order by device, copy_no) from public.account_copies where group_id=gid) = 'PS41,PS42,PS51,PS52',
    (select string_agg(device||copy_no::text, ',' order by device, copy_no) from public.account_copies where group_id=gid));
  perform t.check('الحالات الأولية للنسخ كما أُرسلت',
    (select string_agg(status, ',' order by id) from public.account_copies where group_id=gid) = 'جاهز,جاهز,محجوز,جاهز',
    (select string_agg(status, ',' order by id) from public.account_copies where group_id=gid));
  perform t.check('has_password = true ويوجد صف في الأسرار', (select has_password from public.account_groups where id=gid) and exists(select 1 from public.account_group_secrets where group_id=gid));
  perform t.check('سجل الإضافة بهوية S1 الحقيقية',
    exists(select 1 from public.activity_log where type='إضافة حساب' and user_id=S1 and user_name='موظف واحد'));

  -- ===== B) مستخدم بلا صف في profiles =====
  perform t.check('N يرى 0 حسابات', t.val('select count(*) from public.account_groups', N) = '0', t.val('select count(*) from public.account_groups', N));
  perform t.check('N يرى 0 نسخ',    t.val('select count(*) from public.account_copies', N) = '0');
  perform t.check('N يرى 0 سجلات',  t.val('select count(*) from public.activity_log', N) = '0');
  perform t.check('N لا يرى صفوف profiles', t.val('select count(*) from public.profiles', N) = '0');
  r := t.run(create_sql, N);  perform t.check('N لا ينشئ حساباً', r like '42501%', r);
  r := t.run($q$insert into public.people(name) values ('x')$q$, N); perform t.check('N لا يضيف أشخاصاً (RLS)', r like '42501%', r);
  r := t.run('select public.get_password_enc('||gid||')', N); perform t.check('N لا يطلب كلمة مرور', r like '42501%', r);

  -- ===== C) موظف موقوف =====
  perform t.check('الموقوف يرى 0 حسابات', t.val('select count(*) from public.account_groups', I) = '0');
  r := t.run(create_sql, I);  perform t.check('الموقوف لا ينشئ حساباً', r like '42501%', r);
  r := t.run('select public.set_copy_status(1,''مباع'',1)', I); perform t.check('الموقوف لا يغيّر حالة', r like '42501%', r);

  -- ===== D) موظف مفعّل: القراءة المسموحة =====
  perform t.check('S2 يرى حساب S1 (البيانات مشتركة بين الموظفين)', t.val('select count(*) from public.account_groups', S2) = '1');
  perform t.check('S2 يرى النسخ الأربع', t.val('select count(*) from public.account_copies', S2) = '4');
  perform t.check('الموظف يرى صفه فقط في profiles', t.val('select count(*) from public.profiles', S1) = '1', t.val('select count(*) from public.profiles', S1));
  perform t.check('الموظف يرى سجل العمليات', t.val('select count(*) from public.activity_log', S2)::int >= 1);

  -- ===== D2) الممنوعات على الموظف =====
  r := t.run('select * from public.account_group_secrets', S1);  perform t.check('الموظف لا يقرأ جدول كلمات المرور', r like '42501%', r);
  r := t.run('select password_enc from public.account_group_secrets', S1); perform t.check('ولا العمود password_enc', r like '42501%', r);
  r := t.run($q$insert into public.account_groups(email) values ('hack')$q$, S1); perform t.check('لا إدراج مباشر في account_groups', r like '42501%', r);
  r := t.run('update public.account_groups set email=''hack''', S1);              perform t.check('لا تعديل مباشر في account_groups', r like '42501%', r);
  r := t.run('delete from public.account_groups', S1);                            perform t.check('لا حذف مباشر في account_groups', r like '42501%', r);
  r := t.run('update public.account_copies set status=''مباع''', S1);             perform t.check('لا تعديل مباشر في account_copies', r like '42501%', r);
  r := t.run('delete from public.account_copies', S1);                            perform t.check('لا حذف مباشر في account_copies', r like '42501%', r);
  r := t.run($q$insert into public.activity_log(type) values ('مزوّر')$q$, S1);   perform t.check('لا كتابة مباشرة في السجل (منع التزوير)', r like '42501%', r);
  r := t.run('update public.activity_log set details=''x''', S1);                 perform t.check('لا تعديل للسجل', r like '42501%', r);
  r := t.run('delete from public.activity_log', S1);                              perform t.check('لا حذف من السجل', r like '42501%', r);
  r := t.run($q$insert into public.profiles(id,full_name,role) values ('00000000-0000-0000-0000-000000000005','x','admin')$q$, S1); perform t.check('لا إدراج مباشر في profiles', r like '42501%', r);
  r := t.run('update public.profiles set role=''admin'' where id='''||S1||'''', S1);   perform t.check('الموظف لا يرقّي نفسه مباشرة', r like '42501%', r);
  r := t.run('select public.admin_update_profile('''||S1||''',null,''admin'',null)', S1); perform t.check('الموظف لا يستدعي admin_update_profile', r like '%forbidden%', r);
  r := t.run('select public.admin_create_profile('''||U||''',''n'',''n@x'',''staff'')', S1); perform t.check('الموظف لا يضيف مستخدمين', r like '%forbidden%', r);

  -- ===== E) كلمات المرور المشفّرة =====
  v := t.val('select public.get_password_enc('||gid||')', S2);
  perform t.check('الموظف يحصل على النص المشفّر عبر الدالة فقط', v = 'v1:ENC1', v);
  perform t.check('طلب كلمة المرور يُسجَّل باسم S2', exists(select 1 from public.activity_log where type='كشف كلمة المرور' and user_id=S2));
  v := t.val('select count(*) from public.get_all_password_enc()', S2);
  perform t.check('get_all_password_enc يعيد كلمات الحسابات المشفّرة لمن يملك الصلاحية', v = '1', v);
  perform t.check('تصدير كلمات المرور يُسجَّل باسم S2 مع العدد', exists(select 1 from public.activity_log where type='تصدير كلمات المرور' and user_id=S2 and details like '1 %'));
  -- صلاحية كلمات المرور (ليست تلقائية لكل موظف)
  perform t.check('الافتراضي: الموظف الجديد بلا صلاحية كلمات المرور', (select can_view_passwords from public.profiles where id=S1) = false);
  r := t.run('select public.get_password_enc('||gid||')', S1);  perform t.check('S1 بلا صلاحية: لا كشف', r like '%forbidden_passwords%', r);
  r := t.run('select * from public.get_all_password_enc()', S1); perform t.check('S1 بلا صلاحية: لا تصدير', r like '%forbidden_passwords%', r);
  r := t.run('select public.log_password_copy('||gid||')', S1); perform t.check('S1 بلا صلاحية: لا تسجيل نسخ', r like '%forbidden_passwords%', r);
  perform t.check('المحاولات المرفوضة لا تكشف ولا تُسجَّل كعمليات ناجحة', not exists(select 1 from public.activity_log where user_id=S1 and type in ('كشف كلمة المرور','تصدير كلمات المرور','نسخ كلمة المرور')));
  r := t.run('select public.get_password_enc('||gid||')', null, 'anon'); perform t.check('anon لا يكشف', r like '42501%', r);
  perform t.run('select public.log_password_copy('||gid||')', S2);
  perform t.check('النسخ يُسجَّل باسم S2', exists(select 1 from public.activity_log where type='نسخ كلمة المرور' and user_id=S2 and ref='حساب '||gid));
  perform t.check('تسجيل الكشف فيه توقيت واسم المستخدم', exists(select 1 from public.activity_log where type='كشف كلمة المرور' and user_name<>'' and ts is not null));
  perform t.check('المدير يكشف دائماً', t.run('select public.get_password_enc('||gid||')', A) = 'ok');
  perform t.check('الموقوف (حتى مع الصلاحية) لا يكشف', t.run('select public.get_password_enc('||gid||')', N) like '42501%');
  r := t.run('update public.profiles set can_view_passwords=true where id='''||S1||'''', S1); perform t.check('الموظف لا يمنح نفسه الصلاحية مباشرة', r like '42501%', r);
  r := t.run('select public.admin_update_profile('''||S1||''',null,null,null,true)', S1); perform t.check('الموظف لا يمنح نفسه الصلاحية عبر الدالة', r like '%forbidden%', r);
  perform t.run('select public.admin_update_profile('''||S1||''',null,null,null,true)', A);
  perform t.check('المدير يمنح S1 الصلاحية ويُسجَّل المنح', (select can_view_passwords from public.profiles where id=S1) and exists(select 1 from public.activity_log where type='منح صلاحية كلمات المرور' and user_id=A));
  perform t.check('S1 يكشف بعد المنح', t.run('select public.get_password_enc('||gid||')', S1) = 'ok');
  perform t.run('select public.admin_update_profile('''||S1||''',null,null,null,false)', A);
  perform t.check('سحب الصلاحية يُسجَّل ويمنع S1 فوراً', exists(select 1 from public.activity_log where type='سحب صلاحية كلمات المرور' and user_id=A) and t.run('select public.get_password_enc('||gid||')', S1) like '%forbidden_passwords%');

  -- ===== F) تعارض التعديلات + الذرّية =====
  select id, version into cid, cver from public.account_copies where group_id=gid order by id limit 1;
  r := t.run('select public.update_account_group('||gid||','||ver||',''new@b.c'',''login1'',null,''مشحون'',''2026-11-01'',''2026-12-05'',''tester'',''2026-11-01'',''n2'',''[]''::jsonb)', S2);
  perform t.check('تعديل بإصدار صحيح ينجح', r = 'ok', r);
  perform t.check('رقم الإصدار ارتفع', (select version from public.account_groups where id=gid) = ver+1);
  perform t.check('كلمة المرور بقيت (null = بلا تغيير)', (select password_enc from public.account_group_secrets where group_id=gid) = 'v1:ENC1');
  r := t.run('select public.update_account_group('||gid||','||ver||',''stale@b.c'',''l'',null,''مشحون'',null,null,'''',null,'''',''[]''::jsonb)', S1);
  perform t.check('تعديل بإصدار قديم يُرفض بـ PT409', r like 'PT409%', r);
  perform t.check('لم يُكتب شيء من التعديل المرفوض', (select email from public.account_groups where id=gid) = 'new@b.c');
  -- ذرّية: الحساب بإصدار صحيح لكن نسخة بإصدار قديم => تُلغى العملية كلها
  r := t.run('select public.update_account_group('||gid||','||(ver+1)||',''atomic@b.c'',''l'',null,''مشحون'',null,null,'''',null,'''',''[{"id":'||cid||',"status":"مباع","version":99}]''::jsonb)', S1);
  perform t.check('تعارض نسخة داخل التعديل يُرفض', r like 'PT409%', r);
  perform t.check('الذرّية: لم يتغير بريد الحساب عند فشل نسخة', (select email from public.account_groups where id=gid) = 'new@b.c');
  r := t.run('select public.update_account_group('||gid||','||(ver+1)||',''ok2@b.c'',''l'',''v1:ENC2'',''مشحون'',null,null,'''',null,'''',''[{"id":'||cid||',"status":"غير متوفر","version":'||cver||'}]''::jsonb)', S1);
  perform t.check('تعديل مع تغيير حالة نسخة وكلمة مرور جديدة ينجح', r = 'ok', r);
  perform t.check('تغيّرت كلمة المرور المشفّرة', (select password_enc from public.account_group_secrets where group_id=gid) = 'v1:ENC2');
  perform t.check('تغيّرت حالة النسخة', (select status from public.account_copies where id=cid) = 'غير متوفر');
  perform t.check('سُجّل تغيير الحالة بالتفصيل', exists(select 1 from public.activity_log where type='تغيير حالة نسخة' and details='جاهز ← غير متوفر'));

  select version into cver from public.account_copies where id=cid;
  r := t.run('select public.set_copy_status('||cid||',''محجوز'','||(cver-1)||')', S2);
  perform t.check('set_copy_status بإصدار قديم يُرفض', r like 'PT409%', r);
  r := t.run('select public.set_copy_status('||cid||',''محجوز'','||cver||')', S2);
  perform t.check('set_copy_status بإصدار صحيح ينجح', r = 'ok' and (select status from public.account_copies where id=cid)='محجوز', r);
  r := t.run('select public.set_copy_status('||cid||',''حالة_خاطئة'','||(cver+1)||')', S2);
  perform t.check('حالة غير مسموحة تُرفض بقيد CHECK', r like '23514%', r);
  r := t.run('select public.set_copy_status(999999,''مباع'',1)', S2);
  perform t.check('نسخة غير موجودة PT404', r like 'PT404%', r);

  -- ===== G) الحذف الناعم والتراجع =====
  r := t.run('select public.delete_account_group('||gid||')', S1);
  perform t.check('الحذف الناعم ينجح', r = 'ok' and (select deleted_at from public.account_groups where id=gid) is not null, r);
  r := t.run('select public.set_copy_status('||cid||',''مباع'',1)', S1);
  perform t.check('لا تغيير حالة لنسخة حساب محذوف', r like 'PT404%', r);
  perform t.check('كلمة مرور الحساب المحذوف لا تُعاد', t.val('select public.get_password_enc('||gid||')', S2) is null);
  r := t.run('select public.delete_account_group('||gid||')', S1);
  perform t.check('حذف مكرر PT404', r like 'PT404%', r);
  r := t.run('select public.restore_account_group('||gid||')', S2);
  perform t.check('التراجع عن الحذف ينجح', r = 'ok' and (select deleted_at from public.account_groups where id=gid) is null, r);

  -- ===== H) الأشخاص: صلاحيات + إصدار + سجل =====
  r := t.run($q$insert into public.people(name, job_title, phone, notes) values ('أحمد','موظف','050','ن')$q$, S1);
  perform t.check('الموظف يضيف شخصاً', r = 'ok', r);
  perform t.check('إضافة الشخص سُجّلت', exists(select 1 from public.activity_log where type='إضافة شخص' and details='أحمد' and user_id=S1));
  r := t.run($q$insert into public.people(id, name) values ('11111111-1111-1111-1111-111111111111','y')$q$, S1);
  perform t.check('لا يحدّد المتصفح id بنفسه', r like '42501%', r);
  r := t.run($q$update public.people set name='أحمد 2' where name='أحمد'$q$, S2);
  perform t.check('موظف آخر يعدّل الشخص', r = 'ok', r);
  perform t.check('إصدار الشخص ارتفع إلى 2', (select version from public.people where name='أحمد 2') = 2);
  perform t.check('تعديل بشرط الإصدار القديم لا يطابق أي صف (كشف تعارض)',
    t.val($q$with u as (update public.people set name='x' where name='أحمد 2' and version=1 returning 1) select count(*) from u$q$, S1) = '0');
  r := t.run($q$update public.people set version=50 where name='أحمد 2'$q$, S1);
  perform t.check('لا يعدّل العميل عمود version مباشرة', r like '42501%', r);
  r := t.run($q$delete from public.people where name='أحمد 2'$q$, S1);
  perform t.check('الموظف يحذف شخصاً', r = 'ok', r);
  perform t.check('الحذف سُجّل', exists(select 1 from public.activity_log where type='حذف شخص'));

  -- ===== I) المدير وإدارة المستخدمين =====
  perform t.check('المدير يرى كل المستخدمين', t.val('select count(*) from public.profiles', A) = '4', t.val('select count(*) from public.profiles', A));
  r := t.run('select public.admin_create_profile('''||U||''',''مستخدم جديد'',''newbie@x.test'',''staff'')', A);
  perform t.check('المدير يضيف مستخدماً', r = 'ok', r);
  r := t.run('select public.admin_create_profile('''||U||''',''مستخدم جديد'',''newbie@x.test'',''staff'')', A);
  perform t.check('إضافة مكررة تُرفض (23505)', r like '23505%', r);
  r := t.run('select public.admin_create_profile('''||U||''',''x'',''x@x'',''superuser'')', A);
  perform t.check('دور غير معروف يُرفض', r like '%invalid_input%' or r like '23%', r);
  perform t.check('المستخدم الجديد يستطيع العمل فوراً', t.val('select count(*) from public.account_groups', U) = '1');
  r := t.run('select public.admin_update_profile('''||A||''',null,''staff'',null)', A);
  perform t.check('المدير لا يخفض نفسه', r like '%cannot_modify_self%', r);
  r := t.run('select public.admin_update_profile('''||A||''',null,null,false)', A);
  perform t.check('المدير لا يوقف نفسه', r like '%cannot_modify_self%', r);
  r := t.run('select public.admin_update_profile('''||S2||''',null,''admin'',null)', A);
  perform t.check('المدير يرقّي موظفاً إلى مدير', r = 'ok', r);
  r := t.run('select public.admin_create_profile('''||gen_random_uuid()||''',''x'',''x@x'',''staff'')', S2);
  perform t.check('بعد الترقية يصبح S2 قادراً على أعمال المدير (يفشل هنا فقط بسبب FK لمستخدم غير موجود)', r like '23503%', r);
  r := t.run('select public.admin_update_profile('''||S2||''',null,''staff'',null)', A);
  perform t.check('المدير يعيد S2 موظفاً', r = 'ok', r);

  -- إيقاف الموظف يقطع وصوله فوراً
  r := t.run('select public.admin_update_profile('''||S1||''',null,null,false)', A);
  perform t.check('المدير يوقف S1', r = 'ok', r);
  perform t.check('S1 الموقوف يرى 0 حسابات فوراً', t.val('select count(*) from public.account_groups', S1) = '0');
  r := t.run(create_sql, S1); perform t.check('S1 الموقوف لا ينشئ حساباً', r like '42501%', r);
  r := t.run('select public.admin_update_profile('''||S1||''',null,null,true)', A);
  perform t.check('إعادة تفعيل S1', r = 'ok' and t.val('select count(*) from public.account_groups', S1) = '1', r);
  r := t.run('select public.admin_update_profile('''||S1||''',''اسم جديد'',null,null)', A);
  perform t.check('تعديل اسم المستخدم', r = 'ok' and (select full_name from public.profiles where id=S1) = 'اسم جديد', r);
  v := t.val(create_sql, S1);
  perform t.check('S1 بعد إعادة التفعيل ينشئ حساباً', v not like 'ERR%', left(v,150));
  perform t.check('السجل يكتب الاسم الجديد بعد تغييره', exists(select 1 from public.activity_log where type='إضافة حساب' and user_name='اسم جديد'));

  -- ===== I2) تعديل «الأشخاص» لا يمنح صلاحيات =====
  perform t.check('جدول الأشخاص ليس فيه عمود role (المسمى الوظيفي job_title نصي فقط)',
    not exists(select 1 from information_schema.columns where table_schema='public' and table_name='people' and column_name='role')
    and exists(select 1 from information_schema.columns where table_schema='public' and table_name='people' and column_name='job_title'));
  r := t.run($q$insert into public.people(name, job_title) values ('مدير مزعوم','admin')$q$, S2);
  perform t.check('الموظف يكتب job_title = admin في الأشخاص', r = 'ok', r);
  r := t.run('select public.admin_update_profile('''||S2||''',null,''admin'',null)', S2);
  perform t.check('ورغم ذلك لا يملك صلاحية المدير', r like '%forbidden%', r);
  perform t.check('is_admin() ما زالت false للموظف', t.val('select public.is_admin()', S2) = 'false');
  r := t.run('update public.profiles set role=''admin'' where id='''||S2||'''', S2);
  perform t.check('الموظف لا يعدّل دوره في profiles', r like '42501%', r);
  r := t.run('update public.profiles set active=false where id='''||A||'''', S2);
  perform t.check('الموظف لا يعدّل صلاحيات الآخرين في profiles', r like '42501%', r);
  r := t.run($q$update public.profiles set full_name='x'$q$, S2);
  perform t.check('ولا حتى اسمه', r like '42501%', r);
  perform t.check('دور S2 لم يتغير فعلاً', (select role from public.profiles where id=S2) = 'staff');

  -- ===== I3) الحذف والاستعادة: بقاء البيانات + سجل واضح =====
  r := t.run('select public.delete_account_group('||gid||')', S2);
  perform t.check('S2 يحذف الحساب (ناعماً)', r = 'ok', r);
  perform t.check('deleted_by = S2', (select deleted_by from public.account_groups where id=gid) = S2);
  perform t.check('بيانات الحساب المحذوف باقية في القاعدة (النسخ وكلمة المرور المشفّرة)',
    (select count(*) from public.account_copies where group_id=gid) = 4 and exists(select 1 from public.account_group_secrets where group_id=gid));
  perform t.check('الموظف يستطيع رؤية المحذوفات لاستعادتها', t.val('select count(*) from public.account_groups where deleted_at is not null', S1) = '1');
  perform t.check('سجل الحذف باسم S2', exists(select 1 from public.activity_log where type='حذف حساب' and user_id=S2 and ref='حساب '||gid));
  r := t.run('select public.restore_account_group('||gid||')', S1);
  perform t.check('S1 يستعيد الحساب', r = 'ok' and (select deleted_at is null and deleted_by is null from public.account_groups where id=gid), r);
  perform t.check('سجل الاستعادة باسم S1', exists(select 1 from public.activity_log where type='استعادة حساب' and user_id=S1 and ref='حساب '||gid));
  r := t.run('select public.restore_account_group('||gid||')', S1);
  perform t.check('استعادة حساب غير محذوف PT404', r like 'PT404%', r);

  -- ===== I4) حدّ المحاولات =====
  r := t.run('select public.rate_limit_hit(''t'',3,60)', S1);                  perform t.check('المستخدم لا يستدعي rate_limit_hit', r like '42501%', r);
  r := t.run('select public.rate_limit_hit(''t'',3,60)', null, 'anon');       perform t.check('anon لا يستدعي rate_limit_hit', r like '42501%', r);
  r := t.run('select * from public.rate_limits', S1);                          perform t.check('المستخدم لا يقرأ rate_limits', r like '42501%', r);
  v := '';
  for i in 1..5 loop
    v := v || case when i>1 then ',' else '' end || t.val('select public.rate_limit_hit(''login:test'',3,60)->>''allowed''', null, 'service_role');
  end loop;
  perform t.check('أول 3 محاولات مسموحة والبقية مرفوضة', v = 'true,true,true,false,false', v);
  perform t.run('select public.rate_limit_reset(''login:test'')', null, 'service_role');
  perform t.check('إعادة التصفير تعمل', t.val('select public.rate_limit_hit(''login:test'',3,60)->>''allowed''', null, 'service_role') = 'true');
  perform t.val('select public.rate_limit_hit(''win'',1,1)', null, 'service_role');
  perform t.val('select public.rate_limit_hit(''win'',1,1)', null, 'service_role');
  perform pg_sleep(1.3);
  perform t.check('النافذة الزمنية تنتهي فيُسمح من جديد', t.val('select public.rate_limit_hit(''win'',1,1)->>''allowed''', null, 'service_role') = 'true');

  -- ===== J) فحوص بنيوية =====
  perform t.check('anon بلا أي صلاحية جدول', not exists (select 1 from information_schema.role_table_grants where grantee='anon' and table_schema='public'));
  perform t.check('authenticated بلا أي صلاحية على جدول الأسرار', not has_table_privilege('authenticated','public.account_group_secrets','select')
                  and not has_table_privilege('authenticated','public.account_group_secrets','insert'));
  perform t.check('جدول الأسرار ليس في Realtime', not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='account_group_secrets'));
  perform t.check('جداول Realtime هي المقررة فقط (بلا أسرار ولا rate_limits)', (select array_agg(tablename::text order by tablename) from pg_publication_tables where pubname='supabase_realtime') = array['account_copies','account_groups','activity_log','people','profiles']);
  perform t.check('RLS مفعّل على كل جداول public', not exists (select 1 from pg_tables where schemaname='public' and not rowsecurity));
  perform t.check('anon لا ينفّذ أي دالة عامة', not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and has_function_privilege('anon', p.oid, 'execute')));
  perform t.check('write_log غير قابلة للاستدعاء من authenticated', not has_function_privilege('authenticated','public.write_log(text,text,text)','execute'));
end $$;

\echo ==== النتائج ====
select case when ok then 'PASS' else 'FAIL' end as res, name, case when ok then '' else detail end as detail from t.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed, count(*) as total from t.results;
