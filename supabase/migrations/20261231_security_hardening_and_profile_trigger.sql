-- Lumina PDF Translator - hardening de seguranca + trigger de perfil
-- Aplicar APOS: 20261228_add_translation_jobs_and_billing_events.sql
-- Consolida security_hardening.sql e fix_profiles_trigger.sql, alinhado ao setup_new_project.sql.

-- ============================================================
-- 1. profiles: cliente so le o proprio perfil
-- ============================================================
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.profiles FROM anon, authenticated;
REVOKE ALL ON public.profiles FROM anon;
GRANT SELECT ON public.profiles TO authenticated;

-- ============================================================
-- 2. RPCs: somente service_role executa
-- ============================================================
REVOKE EXECUTE ON FUNCTION public.increment_chars(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.increment_quota_limit(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_chars(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_quota_limit(uuid, bigint) TO service_role;

-- ============================================================
-- 3. translation_jobs: cliente so le os proprios jobs
-- ============================================================
DROP POLICY IF EXISTS "Users can insert own translation jobs" ON public.translation_jobs;
DROP POLICY IF EXISTS "Users can update own translation jobs" ON public.translation_jobs;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.translation_jobs FROM anon, authenticated;
REVOKE ALL ON public.translation_jobs FROM anon;
GRANT SELECT ON public.translation_jobs TO authenticated;

-- ============================================================
-- 4. billing_events: cliente so le os proprios eventos
-- ============================================================
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.billing_events FROM anon, authenticated;
REVOKE ALL ON public.billing_events FROM anon;
GRANT SELECT ON public.billing_events TO authenticated;

-- ============================================================
-- 5. translations: sem UPDATE pelo cliente
-- ============================================================
REVOKE UPDATE, TRUNCATE ON public.translations FROM anon, authenticated;
REVOKE ALL ON public.translations FROM anon;

-- ============================================================
-- 6. Trigger de perfil no cadastro (executavel pelo Auth)
-- ============================================================
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- 7. Backfill de perfis ausentes
-- ============================================================
INSERT INTO public.profiles (id, plan_type, characters_used, quota_limit, files_this_month)
SELECT u.id, 'free', 0, 5000, 0
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
WHERE p.id IS NULL
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
