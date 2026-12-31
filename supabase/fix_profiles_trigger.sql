-- Lumina PDF Translator - corrige a criacao automatica de perfis
-- Execute no SQL Editor do Supabase.
-- Motivo: depois do endurecimento de seguranca, o trigger de cadastro
-- deixou de criar o registro em public.profiles.

-- 1. Garante que a funcao pode ser executada pelo papel que insere usuarios no Auth
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

-- 2. Recria o trigger em auth.users
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- 3. Cria perfis para usuarios que ficaram sem registro
INSERT INTO public.profiles (id, plan_type, characters_used, quota_limit, files_this_month)
SELECT u.id, 'free', 0, 5000, 0
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
WHERE p.id IS NULL
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
