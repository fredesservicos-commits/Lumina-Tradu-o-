-- translation_jobs table – tracks each translation job (replaces in‑memory Map)
CREATE TABLE IF NOT EXISTS public.translation_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  target_lang TEXT NOT NULL DEFAULT 'Portuguese',
  status TEXT NOT NULL DEFAULT 'processing',  -- processing | completed | failed
  result_url TEXT,                           -- URL do arquivo final no R2/Blob
  pdf_output_path TEXT,                      -- caminho relativo no storage
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.translation_jobs ENABLE ROW LEVEL SECURITY;

-- billing_events table – audit trail for credits/plan changes
CREATE TABLE IF NOT EXISTS public.billing_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,                  -- 'translation', 'plan_upgrade', 'credits_purchase', etc.
  chars_count BIGINT NOT NULL DEFAULT 0,
  amount_cents INTEGER,                      -- valor em centavos (Stripe)
  stripe_payment_id TEXT,                    -- ID do pagamento Stripe (se houver)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_events ENABLE ROW LEVEL SECURITY;

-- RLS: Users can view own translation jobs
CREATE POLICY "Users can view own translation jobs"
  ON public.translation_jobs FOR SELECT
  USING (auth.uid() = user_id);

-- Escrita em translation_jobs é feita apenas pelo servidor (service_role).
-- Nenhuma policy de INSERT/UPDATE para o usuário final (ver migration de hardening).

-- RLS: Users can view own billing events
CREATE POLICY "Users can view own billing events"
  ON public.billing_events FOR SELECT
  USING (auth.uid() = user_id);

-- RLS: Admins can view all billing events (optional – enable if you have admin UI)
-- CREATE POLICY "Admins can view all billing events"
--   ON public.billing_events FOR SELECT
--   USING (auth.uid() IN (SELECT id FROM public.profiles WHERE is_admin = true));

-- Ensure RPCs exist (they were in the initial migration; this re‑creates them safely)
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

-- Comment block for reference
COMMENT ON TABLE public.translation_jobs IS 'Rastrea cada job de tradução; substitui o Map em memória.';
COMMENT ON TABLE public.billing_events IS 'Registro de eventos de faturamento/ créditos para auditoria.';
COMMENT ON FUNCTION public.increment_chars(user_id, amount) IS 'Incrementa o campo characters_used do perfil do usuário.';
COMMENT ON FUNCTION public.increment_quota_limit(user_id, amount) IS 'Incrementa o campo quota_limit do perfil do usuário.';