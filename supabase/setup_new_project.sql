-- Lumina PDF Translator - instalação completa do banco no projeto Supabase novo
-- Executar uma vez no SQL Editor do Supabase (Dashboard > SQL Editor > New query).

-- ============================================================
-- 1. Tabelas
-- ============================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_type TEXT NOT NULL DEFAULT 'free',
  characters_used BIGINT NOT NULL DEFAULT 0,
  quota_limit BIGINT NOT NULL DEFAULT 5000,
  files_this_month INTEGER NOT NULL DEFAULT 0,
  quota_month TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'),
  is_admin BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.translations (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  target_lang TEXT NOT NULL DEFAULT 'Portuguese',
  result_url TEXT,
  extension TEXT,
  status TEXT DEFAULT 'completed',
  metrics JSONB,
  task_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.translations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.translation_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  target_lang TEXT NOT NULL DEFAULT 'Portuguese',
  status TEXT NOT NULL DEFAULT 'processing',
  result_url TEXT,
  pdf_output_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.translation_jobs ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.billing_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  chars_count BIGINT NOT NULL DEFAULT 0,
  amount_cents INTEGER,
  stripe_payment_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_events ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 2. Funções RPC
-- ============================================================
CREATE OR REPLACE FUNCTION public.increment_chars(user_id UUID, amount BIGINT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.profiles
  SET characters_used = characters_used + amount
  WHERE id = user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_quota_limit(user_id UUID, amount BIGINT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.profiles
  SET quota_limit = quota_limit + amount
  WHERE id = user_id;
END;
$$;

-- ============================================================
-- 3. Trigger: cria o perfil automaticamente no cadastro
-- ============================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, plan_type, characters_used, quota_limit, files_this_month, quota_month)
  VALUES (NEW.id, 'free', 0, 5000, 0, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- 4. RLS (políticas)
-- ============================================================
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile"
  ON public.profiles FOR SELECT
  USING (auth.uid() = id);

-- Sem policy de UPDATE: o cliente só lê o próprio perfil.
-- Alterações de plano/quota são feitas apenas pelo servidor (service_role).

DROP POLICY IF EXISTS "Users can view own translations" ON public.translations;
CREATE POLICY "Users can view own translations"
  ON public.translations FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own translations" ON public.translations;
CREATE POLICY "Users can insert own translations"
  ON public.translations FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own translations" ON public.translations;
CREATE POLICY "Users can delete own translations"
  ON public.translations FOR DELETE
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own translation jobs" ON public.translation_jobs;
CREATE POLICY "Users can view own translation jobs"
  ON public.translation_jobs FOR SELECT
  USING (auth.uid() = user_id);

-- Sem policies de INSERT/UPDATE em translation_jobs: somente o servidor escreve.

DROP POLICY IF EXISTS "Users can view own billing events" ON public.billing_events;
CREATE POLICY "Users can view own billing events"
  ON public.billing_events FOR SELECT
  USING (auth.uid() = user_id);

-- ============================================================
-- 5. Perfis para usuários que já existem no Auth
-- ============================================================
INSERT INTO public.profiles (id, plan_type, characters_used, quota_limit, files_this_month, quota_month)
SELECT id, 'free', 0, 5000, 0, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')
FROM auth.users
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- 6. Privilégios mínimos para anon/authenticated
-- ============================================================
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.profiles FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.translation_jobs FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.billing_events FROM anon, authenticated;
REVOKE UPDATE, TRUNCATE ON public.translations FROM anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT SELECT ON public.translation_jobs TO authenticated;
GRANT SELECT ON public.billing_events TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.translations TO authenticated;

REVOKE EXECUTE ON FUNCTION public.increment_chars(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.increment_quota_limit(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_chars(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_quota_limit(uuid, bigint) TO service_role;

-- ============================================================
-- 7. Recarregar o schema cache do PostgREST
-- ============================================================
NOTIFY pgrst, 'reload schema';
