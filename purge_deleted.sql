-- حذف نهائي (لا رجعة فيه) للحسابات التي حُذفت ناعماً منذ أكثر من N يوماً. لا يتم تلقائياً ولا من الموقع.
-- شغّله يدوياً في SQL Editor بعد أخذ نسخة احتياطية. غيّر المدة حسب سياستك.
-- 1) عاين ما سيُحذف:
select id, email, deleted_at from public.account_groups where deleted_at < now() - interval '90 days' order by deleted_at;
-- 2) نفّذ الحذف (يحذف النسخ وكلمة المرور المشفّرة تلقائياً عبر CASCADE). أزل التعليق للتنفيذ:
-- delete from public.account_groups where deleted_at < now() - interval '90 days';
