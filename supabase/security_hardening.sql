-- Lumina PDF Translator - endurecimento de segurança
-- Execute no SQL Editor do Supabase.
-- Fecha brechas que permitiam a um usuário logado (ou anônimo) alterar
-- o próprio plano/quota e escrever em tabelas de controle pelo cliente.

-- ============================================================
-- 1. profiles: cliente só lê o próprio perfil
--    (antes, o usuário podia dar UPDATE em si mesmo e virar admin/plano pago)
-- ============================================================
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.profiles FROM anon, authenticated;
REVOKE ALL ON public.profiles FROM anon;
GRANT SELECT ON public.profiles TO authenticated;

-- ============================================================
-- 2. Funções RPC: só o servidor (service_role) pode executar
--    (antes, qualquer um com a anon key podia chamar increment_quota_limit)
-- ============================================================
REVOKE EXECUTE ON FUNCTION public.increment_chars(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.increment_quota_limit(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_chars(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_quota_limit(uuid, bigint) TO service_role;

-- ============================================================
-- 3. translation_jobs: cliente só lê os próprios jobs
--    (escrita é feita pelo servidor com service_role)
-- ============================================================
DROP POLICY IF EXISTS "Users can insert own translation jobs" ON public.translation_jobs;
DROP POLICY IF EXISTS "Users can update own translation jobs" ON public.translation_jobs;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.translation_jobs FROM anon, authenticated;
REVOKE ALL ON public.translation_jobs FROM anon;
GRANT SELECT ON public.translation_jobs TO authenticated;

-- ============================================================
-- 4. billing_events: cliente só lê os próprios eventos
-- ============================================================
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.billing_events FROM anon, authenticated;
REVOKE ALL ON public.billing_events FROM anon;
GRANT SELECT ON public.billing_events TO authenticated;

-- ============================================================
-- 5. translations: manter SELECT/INSERT/DELETE do próprio histórico
--    (usado pelo app), sem UPDATE
-- ============================================================
REVOKE UPDATE, TRUNCATE ON public.translations FROM anon, authenticated;
REVOKE ALL ON public.translations FROM anon;

NOTIFY pgrst, 'reload schema';
