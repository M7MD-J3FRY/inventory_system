-- أول مدير: أنشئ المستخدم أولاً من Supabase ← Authentication ← Users ← Add user (بريد + كلمة مرور + Auto Confirm)،
-- ثم غيّر البريد أدناه وشغّل هذا الملف مرة واحدة. بعدها يضيف المدير بقية الموظفين من الموقع.
insert into public.profiles (id, full_name, email, role, active)
select id, 'المدير', email, 'admin', true
  from auth.users
 where email = 'REPLACE_WITH_ADMIN_EMAIL@example.com'
on conflict (id) do update set role = 'admin', active = true;

-- تحقق: يجب أن يظهر صف واحد
select id, full_name, email, role, active from public.profiles;
