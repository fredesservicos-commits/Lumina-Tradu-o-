# Supabase migrations - Lumina PDF Translator

Apply in filename order in the Supabase SQL Editor (or via Supabase CLI):

1. `20260606_initial_schema.sql` - tabelas base, RPCs, trigger de perfil, RLS inicial.
2. `20260606_add_admin_role.sql` - coluna `is_admin` em `profiles`.
3. `20261228_add_translation_jobs_and_billing_events.sql` - jobs de traducao e eventos de billing.
4. `20261231_security_hardening_and_profile_trigger.sql` - hardening (cliente so le; RPCs so service_role; trigger/backfill).
5. `20270101_add_quota_month_to_profiles.sql` - coluna `quota_month` para reset mensal de quotas.

`setup_new_project.sql` reproduz o estado final em um projeto novo (use-o em vez das migrations quando criar um banco do zero).
`security_hardening.sql` e `fix_profiles_trigger.sql` sao scripts historicos one-off; a versao consolidada esta na migration 4.
