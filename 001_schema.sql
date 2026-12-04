-- =====================================================================
-- 001: الجداول والمشغّلات المساعدة
-- شغّله في Supabase: SQL Editor (أو: supabase db push)
-- =====================================================================

-- المستخدمون (موظفون ومدراء). يُنشأ الصف من الخادم فقط، ومن لا صف له لا يصل إلى أي بيانات.
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  full_name  text not null check (length(btrim(full_name)) between 1 and 120),
  email      text not null default '',
  role       text not null default 'staff' check (role in ('admin','staff')),
  active     boolean not null default true,
  can_view_passwords boolean not null default false,   -- صلاحية موثّقة لكشف/نسخ/تصدير كلمات مرور PlayStation (المدير يملكها دائماً)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.profiles add column if not exists can_view_passwords boolean not null default false;

-- الحساب (البيانات المشتركة بين نسخه الأربع). الحذف "ناعم" لإمكانية التراجع.
create table if not exists public.account_groups (
  id           bigint generated always as identity primary key,
  email        text not null default '',
  login        text not null default '',
  plus         text not null default 'مشحون' check (plus in ('مشحون','غير مشحون','منتهي')),
  charge_date  date,
  expiry_date  date,
  added_by     text not null default '',
  added_at     date,
  notes        text not null default '',
  has_password boolean not null default false,
  deleted_at   timestamptz,
  deleted_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  created_by   uuid references auth.users(id) on delete set null,
  updated_at   timestamptz not null default now(),
  updated_by   uuid references auth.users(id) on delete set null,
  version      integer not null default 1
);

-- كلمات المرور المشفّرة (AES-256-GCM من الخادم). جدول منفصل: لا صلاحية قراءة للمتصفح ولا بث Realtime.
create table if not exists public.account_group_secrets (
  group_id     bigint primary key references public.account_groups(id) on delete cascade,
  password_enc text not null,
  updated_at   timestamptz not null default now()
);

-- نسخ الحساب: نسختان PS4 ونسختان PS5. المعرّف الرقمي هو رقم النسخة (ACC-0001 ...) ويولّده الخادم.
create table if not exists public.account_copies (
  id         bigint generated always as identity primary key,
  group_id   bigint not null references public.account_groups(id) on delete cascade,
  copy_no    smallint not null check (copy_no in (1,2)),
  device     text not null check (device in ('PS4','PS5')),
  status     text not null default 'جاهز' check (status in ('جاهز','محجوز','مباع','قيد التجهيز','غير متوفر')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  version    integer not null default 1,
  unique (group_id, device, copy_no)
);
create index if not exists account_copies_group_idx on public.account_copies(group_id);
create index if not exists account_groups_alive_idx on public.account_groups(id) where deleted_at is null;

create table if not exists public.people (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 120),
  job_title  text not null default '',   -- مسمى وظيفي نصي فقط، ولا علاقة له بصلاحيات الدخول (الصلاحيات في profiles.role)
  phone      text not null default '',
  notes      text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  version    integer not null default 1
);

-- سجل العمليات: يُكتب من الخادم فقط بهوية المستخدم الحقيقية، فلا يمكن تزويره من المتصفح.
create table if not exists public.activity_log (
  id        bigint generated always as identity primary key,
  ts        timestamptz not null default now(),
  user_id   uuid,
  user_name text not null default '',
  type      text not null,
  ref       text not null default '',
  details   text not null default ''
);
create index if not exists activity_log_ts_idx on public.activity_log(ts desc);

-- عدّاد محاولات (تسجيل الدخول والطلبات الحساسة). يصل إليه الخادم فقط (service_role)، لا المتصفح.
create table if not exists public.rate_limits (
  bucket       text primary key,
  hits         integer not null default 0,
  window_start timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- مشغّلات: رفع رقم الإصدار (للكشف عن تعارض التعديلات) وتاريخ التعديل
-- ---------------------------------------------------------------------
create or replace function public.bump_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version    := old.version + 1;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_groups_bump on public.account_groups;
create trigger trg_groups_bump before update on public.account_groups
  for each row execute function public.bump_version();
drop trigger if exists trg_copies_bump on public.account_copies;
create trigger trg_copies_bump before update on public.account_copies
  for each row execute function public.bump_version();
drop trigger if exists trg_people_bump on public.people;
create trigger trg_people_bump before update on public.people
  for each row execute function public.bump_version();
drop trigger if exists trg_profiles_touch on public.profiles;
create trigger trg_profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- دوال مساعدة للصلاحيات (security definer لتفادي تكرار RLS على profiles)
-- ---------------------------------------------------------------------
create or replace function public.is_active_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active);
$$;

create or replace function public.can_view_passwords() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and (p.role = 'admin' or p.can_view_passwords));
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role = 'admin');
$$;

create or replace function public.actor_name() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.full_name from public.profiles p where p.id = auth.uid()), 'النظام');
$$;

create or replace function public.acc_label(p_id bigint) returns text
language sql immutable set search_path = '' as $$
  select 'ACC-' || lpad(p_id::text, 4, '0');
$$;

-- كتابة سجل العمليات (داخلية: لا تُستدعى من المتصفح)
create or replace function public.write_log(p_type text, p_ref text, p_details text) returns void
language sql security definer set search_path = '' as $$
  insert into public.activity_log(user_id, user_name, type, ref, details)
  values (auth.uid(), public.actor_name(), p_type, coalesce(p_ref,''), coalesce(p_details,''));
$$;

-- سجل تلقائي لتغييرات "الأشخاص"
create or replace function public.log_people_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then perform public.write_log('إضافة شخص', '', new.name);
  elsif tg_op = 'UPDATE' then perform public.write_log('تعديل شخص', '', new.name);
  else perform public.write_log('حذف شخص', '', old.name);
  end if;
  return null;
end $$;

drop trigger if exists trg_people_log on public.people;
create trigger trg_people_log after insert or update or delete on public.people
  for each row execute function public.log_people_change();
