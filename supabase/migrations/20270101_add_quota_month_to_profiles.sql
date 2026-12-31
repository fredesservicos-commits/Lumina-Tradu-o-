-- Lumina PDF Translator - rastreamento do mes de reset da quota
-- Aplicar APOS: 20261231_security_hardening_and_profile_trigger.sql

-- 1. Coluna quota_month (formato YYYY-MM em UTC)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS quota_month TEXT;

-- Backfill para perfis existentes: usa o mes/ano atual em UTC
UPDATE public.profiles
  SET quota_month = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')
  WHERE quota_month IS NULL;

-- Torna a coluna obrigatoria a partir de agora (default do mes atual)
ALTER TABLE public.profiles
  ALTER COLUMN quota_month SET DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');

ALTER TABLE public.profiles
  ALTER COLUMN quota_month SET NOT NULL;

-- 2. Atualiza o trigger de cadastro para definir quota_month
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

-- 3. Recarrega o cache do PostgREST
NOTIFY pgrst, 'reload schema';
