-- =====================================================================
-- 002: العمليات الذرّية (RPC). كل تعديل على الحسابات يمر من هنا فقط.
-- رموز الأخطاء: 42501 ممنوع | PT404 غير موجود | PT409 تعارض إصدار | PT400 مدخلات خاطئة
-- =====================================================================

-- إنشاء حساب + نسخه الأربع + سجل العملية في معاملة واحدة، والأرقام يولّدها الخادم
create or replace function public.create_account_group(
  p_email text, p_login text, p_password_enc text, p_plus text,
  p_charge_date date, p_expiry_date date, p_added_by text, p_added_at date,
  p_notes text, p_statuses text[] default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.account_groups;
  c public.account_copies;
  copies jsonb := '[]'::jsonb;
  devs text[] := array['PS4','PS4','PS5','PS5'];
  nos  smallint[] := array[1,2,1,2];
  i int;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;

  insert into public.account_groups(email, login, plus, charge_date, expiry_date, added_by, added_at, notes,
                                    has_password, created_by, updated_by)
  values (coalesce(p_email,''), coalesce(p_login,''), coalesce(nullif(p_plus,''),'مشحون'), p_charge_date,
          p_expiry_date, coalesce(p_added_by,''), p_added_at, coalesce(p_notes,''),
          coalesce(p_password_enc,'') <> '', auth.uid(), auth.uid())
  returning * into g;

  if coalesce(p_password_enc,'') <> '' then
    insert into public.account_group_secrets(group_id, password_enc) values (g.id, p_password_enc);
  end if;

  for i in 1..4 loop
    insert into public.account_copies(group_id, copy_no, device, status, updated_by)
    values (g.id, nos[i], devs[i], coalesce(nullif(p_statuses[i],''), 'جاهز'), auth.uid())
    returning * into c;
    copies := copies || to_jsonb(c);
  end loop;

  perform public.write_log('إضافة حساب', 'حساب ' || g.id,
    coalesce(nullif(g.email,''), g.login, '') || ' · 4 نسخ (' ||
    public.acc_label((select min(x.id) from public.account_copies x where x.group_id = g.id)) || ' → ' ||
    public.acc_label((select max(x.id) from public.account_copies x where x.group_id = g.id)) || ')');

  return jsonb_build_object('group', to_jsonb(g), 'copies', copies);
end $$;

-- تعديل حساب: يفشل كله إذا تغيّر الحساب أو أي نسخة عند شخص آخر (PT409)
-- p_password_enc = null أو '' ← لا تغيّر كلمة المرور
-- p_copy_changes = [{"id":12,"status":"محجوز","version":3}, ...]
create or replace function public.update_account_group(
  p_id bigint, p_expected_version integer,
  p_email text, p_login text, p_password_enc text, p_plus text,
  p_charge_date date, p_expiry_date date, p_added_by text, p_added_at date,
  p_notes text, p_copy_changes jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.account_groups;
  c public.account_copies;
  ch record;
  copies jsonb;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;

  select * into g from public.account_groups where id = p_id and deleted_at is null for update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if g.version <> p_expected_version then raise exception 'version_conflict' using errcode = 'PT409'; end if;

  update public.account_groups set
    email = coalesce(p_email,''), login = coalesce(p_login,''),
    plus = coalesce(nullif(p_plus,''), plus), charge_date = p_charge_date, expiry_date = p_expiry_date,
    added_by = coalesce(p_added_by,''), added_at = p_added_at, notes = coalesce(p_notes,''),
    has_password = has_password or coalesce(p_password_enc,'') <> ''
  where id = p_id
  returning * into g;

  if coalesce(p_password_enc,'') <> '' then
    insert into public.account_group_secrets(group_id, password_enc) values (p_id, p_password_enc)
    on conflict (group_id) do update set password_enc = excluded.password_enc, updated_at = now();
  end if;

  for ch in select * from jsonb_to_recordset(coalesce(p_copy_changes,'[]'::jsonb))
                 as x(id bigint, status text, version integer) loop
    select * into c from public.account_copies where id = ch.id and group_id = p_id for update;
    if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
    if c.version <> ch.version then raise exception 'version_conflict' using errcode = 'PT409'; end if;
    if c.status <> ch.status then
      update public.account_copies set status = ch.status where id = c.id;
      perform public.write_log('تغيير حالة نسخة', public.acc_label(c.id), c.status || ' ← ' || ch.status);
    end if;
  end loop;

  perform public.write_log('تعديل حساب', 'حساب ' || g.id, coalesce(g.email,''));

  select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb) into copies
    from public.account_copies x where x.group_id = p_id;
  return jsonb_build_object('group', to_jsonb(g), 'copies', copies);
end $$;

-- تغيير حالة نسخة واحدة (زر «تم البيع» والقائمة)
create or replace function public.set_copy_status(p_copy_id bigint, p_status text, p_expected_version integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.account_copies; old_status text;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  select x.* into c from public.account_copies x
    join public.account_groups g on g.id = x.group_id
   where x.id = p_copy_id and g.deleted_at is null
     for update of x;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if c.version <> p_expected_version then raise exception 'version_conflict' using errcode = 'PT409'; end if;
  if c.status = p_status then return to_jsonb(c); end if;
  old_status := c.status;
  update public.account_copies set status = p_status where id = p_copy_id returning * into c;
  perform public.write_log('تغيير حالة نسخة', public.acc_label(c.id), old_status || ' ← ' || p_status);
  return to_jsonb(c);
end $$;

-- حذف ناعم (يمكن التراجع عنه) وليس حذفاً نهائياً
create or replace function public.delete_account_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.account_groups;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.account_groups set deleted_at = now(), deleted_by = auth.uid() where id = p_id and deleted_at is null returning * into g;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  perform public.write_log('حذف حساب', 'حساب ' || g.id, coalesce(nullif(g.email,''), g.login, '') || ' · حذف مؤقت يمكن استعادته');
  return to_jsonb(g);
end $$;

create or replace function public.restore_account_group(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.account_groups;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.account_groups set deleted_at = null, deleted_by = null where id = p_id and deleted_at is not null returning * into g;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  perform public.write_log('استعادة حساب', 'حساب ' || g.id, coalesce(nullif(g.email,''), g.login, '') || ' · تمت الاستعادة بعد الحذف');
  return to_jsonb(g);
end $$;

-- كلمات المرور المشفّرة (نص مشفّر فقط، لا يفيد بدون مفتاح الخادم).
-- مشروطة بصلاحية can_view_passwords (المدير دائماً)، وكل كشف/نسخ/تصدير يُسجَّل باسم المستخدم والتوقيت في نفس العملية.
create or replace function public.get_password_enc(p_id bigint) returns text
language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not public.can_view_passwords() then raise exception 'forbidden_passwords' using errcode = '42501'; end if;
  select s.password_enc into v from public.account_group_secrets s
    join public.account_groups g on g.id = s.group_id
   where s.group_id = p_id and g.deleted_at is null;
  perform public.write_log('كشف كلمة المرور', 'حساب ' || p_id, '');
  return v;
end $$;

-- يُستدعى بعد أن ينسخ المستخدم كلمة المرور (النسخ يتم في المتصفح، فيُسجَّل هنا)
create or replace function public.log_password_copy(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_view_passwords() then raise exception 'forbidden_passwords' using errcode = '42501'; end if;
  if not exists (select 1 from public.account_groups where id = p_id and deleted_at is null) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  perform public.write_log('نسخ كلمة المرور', 'حساب ' || p_id, '');
end $$;

create or replace function public.get_all_password_enc()
returns table(group_id bigint, password_enc text)
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.is_active_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not public.can_view_passwords() then raise exception 'forbidden_passwords' using errcode = '42501'; end if;
  select count(*) into n from public.account_group_secrets s join public.account_groups g on g.id = s.group_id where g.deleted_at is null;
  perform public.write_log('تصدير كلمات المرور', '', n || ' كلمة مرور');
  return query select s.group_id, s.password_enc from public.account_group_secrets s
    join public.account_groups g on g.id = s.group_id where g.deleted_at is null;
end $$;

-- ---------------------------------------------------------------------
-- إدارة المستخدمين (المدير فقط). إنشاء مستخدم Auth يتم من دالة Netlify، ثم تُسجَّل صلاحياته هنا.
-- ---------------------------------------------------------------------
drop function if exists public.admin_create_profile(uuid,text,text,text);
create or replace function public.admin_create_profile(p_id uuid, p_full_name text, p_email text, p_role text, p_can_view_passwords boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.profiles;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role not in ('admin','staff') or btrim(coalesce(p_full_name,'')) = '' then
    raise exception 'invalid_input' using errcode = 'PT400';
  end if;
  insert into public.profiles(id, full_name, email, role, active, can_view_passwords)
  values (p_id, btrim(p_full_name), coalesce(p_email,''), p_role, true, coalesce(p_can_view_passwords, false))
  returning * into r;
  perform public.write_log('إضافة مستخدم', '', r.full_name || ' (' || r.role || ')' || case when r.can_view_passwords then ' · صلاحية كلمات المرور' else '' end);
  return to_jsonb(r);
end $$;

drop function if exists public.admin_update_profile(uuid,text,text,boolean);
create or replace function public.admin_update_profile(
  p_id uuid, p_full_name text default null, p_role text default null, p_active boolean default null,
  p_can_view_passwords boolean default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.profiles; admins int; before_pw boolean;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role is not null and p_role not in ('admin','staff') then raise exception 'invalid_input' using errcode = 'PT400'; end if;
  if p_id = auth.uid() and ((p_role is not null and p_role <> 'admin') or p_active is false) then
    raise exception 'cannot_modify_self' using errcode = 'PT400';
  end if;
  select * into r from public.profiles where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  before_pw := r.can_view_passwords;

  update public.profiles set
    full_name = coalesce(nullif(btrim(p_full_name),''), full_name),
    role      = coalesce(p_role, role),
    active    = coalesce(p_active, active),
    can_view_passwords = coalesce(p_can_view_passwords, can_view_passwords)
  where id = p_id returning * into r;

  select count(*) into admins from public.profiles where role = 'admin' and active;
  if admins < 1 then raise exception 'last_admin' using errcode = 'PT400'; end if;

  perform public.write_log('تعديل مستخدم', '', r.full_name || ' · ' || r.role || ' · ' || case when r.active then 'مفعّل' else 'موقوف' end);
  if r.can_view_passwords is distinct from before_pw then
    perform public.write_log(case when r.can_view_passwords then 'منح صلاحية كلمات المرور' else 'سحب صلاحية كلمات المرور' end, '', r.full_name);
  end if;
  return to_jsonb(r);
end $$;

-- ---------------------------------------------------------------------
-- حدّ المحاولات (للخادم فقط عبر service_role): يعيد allowed=false عند تجاوز الحد داخل النافذة الزمنية
-- ---------------------------------------------------------------------
create or replace function public.rate_limit_hit(p_bucket text, p_max integer, p_window_seconds integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rate_limits;
begin
  if p_bucket is null or length(p_bucket) > 200 or p_max < 1 or p_window_seconds < 1 then
    raise exception 'invalid_input' using errcode = 'PT400';
  end if;
  insert into public.rate_limits as rl(bucket, hits, window_start) values (p_bucket, 1, clock_timestamp())
  on conflict (bucket) do update set
    hits = case when rl.window_start < clock_timestamp() - make_interval(secs => p_window_seconds) then 1 else rl.hits + 1 end,
    window_start = case when rl.window_start < clock_timestamp() - make_interval(secs => p_window_seconds) then clock_timestamp() else rl.window_start end
  returning * into r;
  if random() < 0.01 then delete from public.rate_limits where window_start < clock_timestamp() - interval '1 day'; end if;
  return jsonb_build_object('allowed', r.hits <= p_max, 'hits', r.hits,
    'retry_after', greatest(0, ceil(extract(epoch from (r.window_start + make_interval(secs => p_window_seconds) - clock_timestamp())))::int));
end $$;

create or replace function public.rate_limit_reset(p_bucket text) returns void
language sql security definer set search_path = '' as $$
  delete from public.rate_limits where bucket = p_bucket;
$$;
