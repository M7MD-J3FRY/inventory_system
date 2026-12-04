-- =====================================================================
-- 003: الأمان: RLS + الصلاحيات + Realtime
-- القاعدة: لا يصل أحد إلى أي بيانات إلا موظف مفعّل له صف في profiles.
-- الكتابة على الحسابات والنسخ ممنوعة مباشرة من المتصفح، وتتم عبر دوال 002 فقط.
-- =====================================================================

alter table public.profiles             enable row level security;
alter table public.account_groups       enable row level security;
alter table public.account_group_secrets enable row level security;
alter table public.account_copies       enable row level security;
alter table public.people               enable row level security;
alter table public.activity_log         enable row level security;
alter table public.rate_limits          enable row level security;

-- سحب كل الصلاحيات الافتراضية ثم منح الحد الأدنى
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant usage on schema public to authenticated;

grant select on public.profiles, public.account_groups, public.account_copies, public.activity_log to authenticated;
grant select (id, name, job_title, phone, notes, created_at, updated_at, updated_by, version) on public.people to authenticated;
grant insert (name, job_title, phone, notes) on public.people to authenticated;
grant update (name, job_title, phone, notes) on public.people to authenticated;
grant delete on public.people to authenticated;
-- account_group_secrets و rate_limits: لا صلاحية لأي دور من المتصفح إطلاقاً.

-- ---- السياسات ----
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists groups_select on public.account_groups;
create policy groups_select on public.account_groups for select to authenticated
  using (public.is_active_staff());

drop policy if exists copies_select on public.account_copies;
create policy copies_select on public.account_copies for select to authenticated
  using (public.is_active_staff());

drop policy if exists log_select on public.activity_log;
create policy log_select on public.activity_log for select to authenticated
  using (public.is_active_staff());

drop policy if exists people_select on public.people;
create policy people_select on public.people for select to authenticated using (public.is_active_staff());
drop policy if exists people_insert on public.people;
create policy people_insert on public.people for insert to authenticated with check (public.is_active_staff());
drop policy if exists people_update on public.people;
create policy people_update on public.people for update to authenticated
  using (public.is_active_staff()) with check (public.is_active_staff());
drop policy if exists people_delete on public.people;
create policy people_delete on public.people for delete to authenticated using (public.is_active_staff());

-- ---- من يستطيع تنفيذ الدوال ----
grant execute on function public.is_active_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.create_account_group(text,text,text,text,date,date,text,date,text,text[]) to authenticated;
grant execute on function public.update_account_group(bigint,integer,text,text,text,text,date,date,text,date,text,jsonb) to authenticated;
grant execute on function public.set_copy_status(bigint,text,integer) to authenticated;
grant execute on function public.delete_account_group(bigint) to authenticated;
grant execute on function public.restore_account_group(bigint) to authenticated;
grant execute on function public.get_password_enc(bigint) to authenticated;
grant execute on function public.get_all_password_enc() to authenticated;
grant execute on function public.admin_create_profile(uuid,text,text,text,boolean) to authenticated;
grant execute on function public.can_view_passwords() to authenticated;
grant execute on function public.log_password_copy(bigint) to authenticated;
grant execute on function public.admin_update_profile(uuid,text,text,boolean,boolean) to authenticated;

grant execute on function public.rate_limit_hit(text,integer,integer) to service_role;
grant execute on function public.rate_limit_reset(text) to service_role;

-- ---- Realtime: الجداول التي تُبثّ تغييراتها (بدون جدول كلمات المرور) ----
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['account_groups','account_copies','people','activity_log','profiles'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', t);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end $$;
