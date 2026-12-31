# Monitoramento e alertas - Lumina PDF Translator

## Error tracking (opcional)
- Defina `SENTRY_DSN` (backend) e `VITE_SENTRY_DSN` (frontend) para ativar.
- Se vazios ou se `@sentry/node` nao estiver instalado, o rastreamento fica desativado sem quebrar o app.

## Azure (Translator / Document Translation)
- Alerta de custo: orcarmento mensal com notificacao por e-mail ao atingir 80% e 100%.
- Alerta de uso: monitorar caracteres traduzidos e numero de requisicoes no Translator.
- Alerta de falhas: erros 4xx/5xx nas chamadas de Document Translation.
- Storage: regra de ciclo de vida de 5 dias em `saida/` (ver `azure_lifecycle.md`).

## Fly.io
- Alerta de disponibilidade: health check `https://lumina.grupofredes.com/healthz` (status != 200).
- Alerta de custo: uso de maquina/egress acima do esperado.
- Alerta de erros: taxa de 5xx no app e reinicios da maquina.
