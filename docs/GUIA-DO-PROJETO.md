# Guia do Projeto — Universo (fonte única de verdade)

> **Leia este documento primeiro, sempre.** Ele existe porque sessões de trabalho (humanas ou
> de IA) começam do zero com frequência, e os outros docs em `docs/` são snapshots de um
> momento específico — ficam desatualizados e nunca são o lugar certo pra confirmar "o que
> está pronto hoje". Este arquivo é o único que se compromete a refletir o estado real do
> código no momento da última revisão abaixo. Se algo aqui contradiz outro doc, este vence.
>
> **Última auditoria (comparado linha a linha com o código real):** 2026-08-27.
> **Como manter isso confiável:** depois de qualquer mudança estrutural (nova fase concluída,
> gap novo descoberto, decisão de arquitetura), atualize a seção relevante aqui na mesma PR —
> não deixe pra uma "sessão de documentação" depois, ela nunca vem.

## O que é o produto

SaaS multi-tenant de agente de IA pra WhatsApp: cada tenant (negócio) tem um agente Gemini que
responde leads reais, agenda compromissos no Google Calendar de verdade, e acompanha
pagamento/CRM. **Está em produção com um tenant pagante real** (um studio de beleza) recebendo
mensagens reais de clientes — qualquer mudança no caminho mensagem/agendamento/pagamento exige
cuidado extra (ver `CLAUDE.md` na raiz pra convenções de código e comandos).

## Mapa visual (onboarding)

`docs/mapa-do-projeto/index.html` é uma versão navegável no navegador do
conteúdo deste guia — diagramas de fluxo por área (mensagem, agenda/
financeiro, CRM/qualidade, marketing/catálogo, administração/alertas),
glossário do que cada arquivo do repositório representa, tabela de estado
real por área, pendências marcadas dentro do próprio fluxo, e (desde
02/09/2026, TASK-0215) uma seção 09 de **fluxo geral unificado** mostrando
como as cinco áreas se conectam entre si — pensada pra quem está começando
a se orientar no projeto. Abra localmente no navegador
(`file://.../docs/mapa-do-projeto/index.html`); não é servido pela
aplicação.

Também existe publicado como página web em:
**https://claude.ai/code/artifact/b7a564a3-024a-4b15-848a-c1323fbc1f4a**
— mesmo conteúdo do arquivo acima, mas acessível por link sem precisar
clonar o repositório. É um Claude Artifact vinculado à conta do dono do
produto, já com compartilhamento habilitado (qualquer um com o link
consegue abrir, não precisa estar logado na mesma conta).

Desde 02/09/2026 (TASK-0219) também existe uma segunda cópia hospedada
independentemente no Render, pra outros analistas acessarem sem depender
de conta/link do Claude:
**https://universo-mapa-arquitetura.onrender.com**
— servida como Static Site a partir de `docs/mapa-do-projeto/site/index.html`,
uma cópia derivada (não a mesma fonte do Artifact acima) com o Mermaid
carregado via CDN e inicializado no carregamento, já que a renderização de
diagrama do arquivo original depende de injeção feita pelo próprio Artifact
na hora de publicar — fora dele, os `<pre class="mermaid">` apareceriam como
texto cru. Hoje aponta pra branch `claude/gestor-refinamento-atendimento-mwu1a7`
(auto-deploy a cada commit nela), não pra `main` — reapontar pro Render se/quando
essa branch for mesclada e apagada. **Ao editar o mapa, atualize as três coisas
na mesma tarefa:** o arquivo fonte, a cópia standalone em `site/index.html`
(ou regenere-a) e republique o Artifact — do contrário os três ficam
desatualizados entre si sem aviso.

**Regra pras próximas sessões:** hoje todo editor deste repositório é uma
sessão de Claude, então editar o arquivo sem republicar o link é
considerado tarefa incompleta, não um passo opcional separado. Sempre que
mudar `docs/mapa-do-projeto/index.html` por uma mudança estrutural real do
projeto (nova fase concluída, gap fechado, feature nova — o mesmo gatilho
que já vale pra este guia), na mesma tarefa: (1) edite o arquivo local,
(2) republique o Artifact **na mesma URL acima** (nunca crie um artefato
novo pra isso — perde o link já compartilhado), (3) valide lint/testes/
build antes de commitar. É um **snapshot mantido manualmente, atualizado
por último em 02/09/2026** (inclui o PR #587/TASK-0208-0209 e a seção de
fluxo geral unificado + pendência do Microsoft Clarity, TASK-0215) — se ninguém
seguir esse passo, o link fica com conteúdo desatualizado mesmo com o
arquivo do repositório já correto. Este arquivo (`GUIA-DO-PROJETO.md`)
continua sendo a fonte de verdade em caso de conflito entre os dois.

## Arquitetura em uma tela

### Correções da auditoria — TASK-0472 (preparadas para revisão)

O envio fracionado propaga entrega parcial e incerta também em falhas comuns.
Texto e áudio preservam ações de agenda nesses casos e escalam para revisão;
só compensam automaticamente quando não há evidência nem incerteza de entrega.
A fila é separada por `tenantId` e telefone e libera entradas concluídas.

O consumidor de áudio resolve mídia Evolution/Meta, executa somente a ação
aprovada e registra o ID disparador, IDs de saída e resultado final. Rascunhos
substituídos por mensagens novas recebem `superseded`. Falhas de geração deixam
trace `generation_failed`; provedor/modelo refletem quem gerou o especialista.
Falhas de geração recorrentes usam um escalonamento por contato/tenant.

O CRM usa `crmVersion` na leitura e `expectedUpdatedAt` no PATCH: versão
obsoleta retorna 409; ausência retorna 428. O primeiro cadastro usa versão
nula e conflito de unicidade, sem substituir cadastro criado em outra tela.
Formulários só confirmam sucesso após persistência. Não exige migration.

A fila de escalonamentos permite filtrar idade sem resolver/arquivar casos
automaticamente. Instância comprovadamente ausente na Evolution é distinguida
como `instance_missing`, mantendo o alerta e o histórico de desconexão.

Pendências operacionais: Clic Piscinas requer revisar/restaurar o vínculo da
instância; a imagem histórica com 401 depende da referência original e acesso
à mídia; a nova tentativa agora recupera a referência pelo ID namespaced,
sempre validando a instância e a empresa antes do download. O mapa no Render ainda acompanha branch antiga; atualizar documentação
local não significa que essa configuração de hospedagem foi corrigida.


### Conciliação de mídia enviada no painel — TASK-0468

O `POST /api/conversations/:phone/send-media` retorna o `messageId` exato do envio.
O painel usa esse ID para substituir o áudio/anexo provisório pelo registro persistido;
se o SSE já trouxe esse registro, remove somente a bolha provisória. Assim, ambas as
ordens de chegada mantêm uma única bolha e descartam a duração estimada da gravação.
Não altera o envio ao provedor nem exige apagar mensagens ou migrar o banco.

### Identidade das mensagens Evolution — TASK-0466

Novas mensagens Evolution usam IDs internos `evo:<instância codificada>:<ID do WhatsApp codificado>`.
A chave primária global de `messages.id` permanece inalterada: duas instâncias podem
guardar a mesma mensagem do WhatsApp sem disputar o mesmo registro nem o objeto de mídia.
O envio traduz o ID interno de volta ao ID original ao citar uma mensagem; o download
de mídia preserva a chave original do webhook. A deduplicação mantém sua chave anterior
por instância, e a recepção verifica registros legados apenas no tenant resolvido.
Não exige recriar cadastros, apagar histórico ou executar migration. Não recupera
automaticamente mensagens perdidas nem corrige erros de sessão/descriptografia da Evolution.

**TASK-0467 — correção da recepção em preparação:** os logs da Evolution exibem
`stream errored out` com `ack class="status"`, compatível com Evolution #2778 e
Baileys #2858. `infra/evolution/` prepara uma imagem derivada do mesmo digest
atualmente em produção, com ACK de Status e proteção da fila offline de rc.9.
O workflow dedicado testa a imagem e permite publicação manual na main revisada.
Sua aplicação no serviço Evolution é uma etapa operacional separada: exige pausa
temporária dos agentes para revisar o histórico represado, breve interrupção do
serviço com disco e validação de recepção. Não foi aplicada em produção nesta tarefa.

```
WhatsApp (Meta Cloud API / Evolution API)
        │  webhook
        ▼
server/routes/webhooks.ts ──► tenantResolver.ts (resolve tenant por phone_number_id, real DB)
        │
        ▼
server/services/autoReply.ts
        ├─ messageBuffer.ts    (agrupa rajada de mensagens, 10s, com recovery persistido)
        ├─ router Gemini/Groq  (classifica: triagem | faq | agendamento | reclamacao)
        └─ especialista Gemini (systemInstruction cacheado por tenant = Camada 1+3;
                                  contents dinâmico = Camada 4 + histórico + mensagem atual)
                │
                ├─ Google Calendar real (consultas durante geração; ações mutáveis planejadas)
        ├─ knowledgeBaseStore (documentos tipados por tenant; blob somente como fallback técnico rastreável)
                └─ conversationStore (Postgres, tenant_id obrigatório)
        │
        ▼
replySafetyGate.ts ──► aprova ou bloqueia o rascunho + plano de agenda
        │ aprovado
        ▼
executor de agenda ──► revalida disponibilidade, aplica uma única ação e só então sendBubbles

Frontend: React+Vite (src/App.tsx) ──► apiFetch real pra maioria das telas
                                    └─ SSE (/api/conversations/stream) pra atualização ao vivo
```

Todo tenant-scoped route resolve `tenantId` do JWT (`req.user.tenantId`), nunca de
body/query — ver `server/services/tenantContext.ts` e `server/middleware/rbac.ts`
(`operator < manager < admin < saas_admin`).

## Estado real por área (auditado em 2026-08-19)

| Área | Status | Detalhe |
|---|---|---|
| Schema multi-tenant (`tenants`, `operators`) | ✅ Feito | 36 migrations reais em `supabase/migrations/` |
| RLS (Row Level Security) | ✅ Efetivo em produção (26/08/2026) | Commit `2aea569` ("feat: enforce tenant RLS runtime context", direto na `main`, sem TASK-XXXX associado) trocou o backend de service key pra uma chave publicável + JWT curto assinado por requisição (`tenantDbContext.ts`, `supabaseClient.ts`), com `config.rlsEnforced` recusando subir sem `SUPABASE_PUBLISHABLE_KEY`/`SUPABASE_JWT_SECRET`. Migration `0049_rls_jwt_tenant_runtime.sql` aplicada. Rollout teve 2 incidentes reais corrigidos na sequência (TASK-0083, mesmo dia): (1) as env vars não foram configuradas no Render ANTES do merge — deploy travou em `update_failed` por ~15min até serem setadas; (2) todos os 8 jobs de fundo (`setInterval`/`startPeriodicJob`) quebraram porque rodam fora de requisição HTTP e nunca têm `TenantDbContext` — corrigido usando `getPlatformDb()` nas listagens cross-tenant e `runWithTenantDbContext({ source: 'job' })` no processamento por-tenant de cada job. Ver `docs/RLS_RUNTIME_ROLLOUT.md`. |
| 8 serviços core migrados pra Postgres por `tenant_id` | ✅ Feito | `conversationStore`, `knowledgeBaseStore`, `escalationStore`, `quickRepliesStore`, `agentStatus`, `appointmentStore`, `reminderStore`, `googleCalendar` — nenhum usa mais Map/JSON em memória |
| Base de Conhecimento tipada e versionada | ⚠️ Runtime publicado; smoke test parcial, issue #96 aberta (27/08/2026, TASK-0101/TASK-0103/TASK-0104/TASK-0105) | A migration `0057_knowledge_base_typed_documents.sql` criou documentos tipados, versões, eventos, RLS JWT e índices únicos parciais. As migrations `0058`/`0059` acrescentaram histórico `archived` e RPCs atômicos de rascunho/publicação, com tenant, papel e ator verificados no JWT. Foram preservados 24 documentos published v1 (3 tenants × 8 tipos), sem remoção de `knowledge_base.data`. A PR #459 foi integrada na `main`: o runtime compõe somente os oito documentos publicados a cada resposta, exclui rascunhos/histórico e mantém fallback rastreável ao blob caso a publicação esteja incompleta ou indisponível. Catálogo público e cópia administrativa leem a mesma fonte publicada por caminho de plataforma explícito. O smoke confirmou banco, painel e catálogo para os tenants validados; a issue permanece aberta até validar uma resposta WhatsApp de teste e a telemetria da aplicação por 24h/ciclo operacional. A interface oferece **Documentação** e uma única operação visual que carrega, salva como rascunho e publica os campos comerciais nos documentos tipados; ela não exibe JSON nem reativa o salvamento do legado. Os **Horários de atendimento** ficam em uma ação própria, pois salvam na agenda real do tenant e não na publicação comercial. |
| Roteamento de webhook multi-tenant | ✅ Feito | `tenantResolver.ts` resolve por `phone_number_id`; canal desconhecido descarta a mensagem (fail-closed), nunca cai num tenant default |
| Google Calendar por tenant | ✅ Feito | tokens OAuth em `tenant_calendar_tokens`, não mais env var global |
| Auth real + RBAC | ✅ Feito | login via bcrypt+JWT contra `operators`; `requireRole` ativo em 7 arquivos de rota |
| Onboarding de tenant | ✅ Feito (criação + ativação guiada) | `POST /api/admin/tenants` (saas_admin) além do script CLI antigo; desde TASK-0081, `TenantActivationChecklist` recalcula o checklist de ativação por tenant a partir do status real do WhatsApp, contexto do agente, horários e catálogo. Desde TASK-0301 (05/09/2026) mora dentro da aba **Empresas** (`saas_admin`), não mais numa Central "Hoje" própria — a Central foi excluída, Atendimento virou a tela padrão do sistema. A conversa de teste é recomendada e requer validação humana antes de campanha. |
| Tenant novo sem dado real mostra catálogo em branco | ✅ Corrigido (25/08/2026, TASK-0078) | Bug real: um tenant recém-criado (sem linha em `knowledge_base` ainda) mostrava o catálogo REAL da Monique (produtos, preços, dado bancário dela) no painel, como fallback silencioso do frontend (`App.tsx` usava `moniqueStudioKnowledgeBase`, cópia fixa no código). Confirmado via query no Postgres de produção que NÃO é vazamento de dado no banco (zero linhas pro tenant novo) — é fallback errado no frontend. `emptyKnowledgeBase` corrige; o catálogo de exemplo da Monique continua disponível só como preset explícito. |
| Trocar de empresa mostrava catálogo de outra empresa | ✅ Corrigido (26/08/2026, TASK-0082) | Bug real, reincidente (2 ocorrências no mesmo dia): selecionar um tenant no seletor (saas_admin) exibia o catálogo de OUTRO tenant. Confirmado nas duas vezes, via query direta no Postgres, que o banco sempre esteve correto — não é vazamento de dado nem cota do Supabase (testado via curl, resposta 401 não 402). Causa real: corrida de requisições em `App.tsx` — o efeito de `GET /api/knowledge-base` ao trocar `activeTenant.id` era o único (dos 4 efeitos por-tenant) sem proteção `cancelled` contra resposta tardia sobrescrever o estado. Corrigido pra seguir o mesmo padrão já usado em CRM/financeiro/escalonamentos. |
| Gestão de tenant (bloqueio/login/pagamento) | ⚠️ Parcial | `tenants.is_active` bloqueia login de forma reversível; o painel permite gerir credenciais de operadores; e `tenant_billing_records` guarda histórico manual mensal do Universo ao tenant. A cobrança automática continua inexistente. Desde TASK-0086, plano, assinatura, capacidades e exceções passaram a ter fonte de verdade própria; a aplicação de guardas por feature nos domínios ainda é incremental. |
| Entitlements e contrato comercial por tenant | ✅ Fundação e primeira oferta aplicadas em produção (26/08/2026, TASK-0086/TASK-0091) | A migration `0052_tenant_entitlements_foundation.sql` criou catálogo global de modelos/features/planos e relações `tenant_subscriptions`, `tenant_feature_overrides`, `tenant_feature_usage` e `tenant_entitlement_audit`, com RLS JWT em todas as tabelas tenant-scoped e negação explícita das globais para API pública. A TASK-0091 adicionou os planos **Essencial** (Gs. 349.000/mês) e **Profissional** (Gs. 649.000/mês), ambos com 13 regras explícitas; preservou os tenants existentes em Compatibilidade integral v1; e criou o piloto inativo `piloto-comercial-essencial`, sem canal nem operador. `GET /api/me/entitlements` usa apenas o tenant do JWT; `saas_admin` gerencia plano e exceções auditáveis pelo painel. Falta conectar guardas de feature gradualmente em cada domínio de negócio. |
| Frontend saindo do localStorage | ✅ Feito | `App.tsx` já faz chamadas reais de API pra quase tudo. **`FinancialDashboard.tsx` foi ligado à API real em 19/08/2026** (`financial.ts`/`financialStore.ts`, migration `financial_transactions`): KPIs e gráficos derivados 100% de transação real, sem número fabricado, e confirmar um comprovante no WhatsApp (card de Escalonamentos) cria a transação sozinho — ver `recordFinancialTransactionForVerifiedPayment` em `conversations.ts`. **Achado real (26/08/2026, TASK-0097): `FinancialDashboard.tsx` nunca é renderizado em lugar nenhum** — a aba "Financeiro" que o usuário vê de verdade é `AgendaFinanceiroCenter.tsx` (`scope="financial"`), com sua própria tabela/UI de transações; `FinancialDashboard.tsx` só aparece hoje num comentário de `App.tsx`. `CLAUDE.md` corrigido pra apontar isso explicitamente. **`OperatorCRM.tsx` também já estava ligado à API real** (`crm.ts`/`crmStore.ts`, migration `crm_lead_state`) desde antes do gap ter sido documentado errado como "100% mock" — o único problema era um banner de aviso desatualizado, removido em 20/08/2026. A ponte automática de fechamento com o Financeiro foi retirada na TASK-0469: marcar um lead como "ganho" salva somente a etapa comercial, sem criar cobrança ou confirmar pagamento. O operador usa "Abrir Financeiro" e registra a transação de forma explícita no módulo existente. Ainda falta gateway de pagamento real (fica registro-only por decisão de escopo). Desde 26/08/2026 (TASK-0097) o Financeiro também tem **despesas recorrentes**: cadastro único (descrição, valor, forma, dia do mês 1-28) em `AgendaFinanceiroCenter.tsx`, gerado automaticamente todo mês pelo job `recurringExpenseJob.ts` (`recurring_expenses`, migration `0056`, RLS JWT), idempotente por `last_generated_month` + `source_ref` único. |
| Central de Qualidade e Aprendizado | ✅ Código + migration aplicados | `QualityAuditCenter.tsx` oferece revisão de sugestões da IA, bugs, ideias de operadores, recomendações e linha do tempo. `qualityAuditStore.ts` e `qualityAudit.ts` mantêm o feedback separado por tenant. O webhook de comprovantes e as decisões humanas de pagamento geram eventos auditáveis. A migration `0040_quality_audit_learning.sql` foi aplicada no projeto Supabase de produção e confirmada via REST: `quality_reviews` e `quality_audit_events` respondem HTTP 200. **Continua sendo só "evidência para revisão humana; não é uma regra automática" (comentário explícito no código)** — não altera o agente sozinha; ver linha "Aprovar e enviar rascunho bloqueado" abaixo pro ciclo que de fato realimenta o agente. |
| Aprovar e enviar rascunho bloqueado (Escalonamentos) | ✅ Feito (26/08/2026, TASK-0093) | Quando o revisor pré-envio bloqueia uma resposta da IA, o rascunho já ficava salvo (agora em `escalations.blocked_draft`, estruturado, migration `0054`) e "Gerar sugestão" já usava esse rascunho — mas só dava pra Copiar/Descartar, nunca enviar, e nada realimentava o agente. Agora tem botão **"Aprovar e enviar"**: manda pelo mesmo caminho real do operador (`POST /api/conversations/:phone/send`, desabilitado se a janela de 24h da Meta já fechou) e só então resolve o caso e grava um "exemplo aprovado" (`tenant_approved_reply_examples`, RLS JWT) — nunca disponível pra `payment_proof`. Os últimos 3 exemplos aprovados do tenant entram no contexto dinâmico (Camada 4, nunca cacheado) das próximas mensagens parecidas, via `autoReply.ts`. Nunca reescreve a Base de Conhecimento sozinho; reversível (basta apagar a linha). Também corrigido: escalonamentos arquivados sumiam de vez da interface (`EscalationsPanel.tsx` filtrava `status !== 'archived'` sem exceção) — agora tem aba **Arquivados** + botão Restaurar. **Bug real achado no mesmo dia usando a própria feature (TASK-0096):** "Gerar sugestão" (`replySafetyGate.ts`) respondeu em português numa conversa em espanhol e descartou um preço já confirmado no catálogo — o prompt tinha a regra de idioma mas nada validava o resultado (diferente do rascunho original do agente, que já validava via `hasSpanishSignal`/`hasPortugueseSignal`). Corrigido: prompt reforçado pra preservar dado confirmado, e nova validação pós-geração que descarta a sugestão (tenta o outro provedor, senão devolve 503 mantendo o bloqueio) se o idioma sair errado. |
| Idempotência de webhook | ✅ Feito | Postgres (`processed_webhook_messages`), sobrevive restart/multi-instância — **doc antigo dizia "em memória", isso está errado, já foi corrigido no código** |
| Buffer de rajada de mensagens | ✅ Feito, com recovery | Map em memória é o caminho rápido, mas cada rajada é persistida (`pending_message_buffers`) e um sweeper recupera se a instância reiniciar no meio da janela |
| SSE de conversas (`conversationEvents.ts`) | ❌ Gap real | `EventEmitter` em memória, single-instance, não sobrevive restart — só tem um poll de 90s como rede de segurança. Vira problema no dia que escalar horizontalmente. |
| Custo de infraestrutura (egress do Supabase) | ⚠️ Mitigado no código (ETag, 25/08) + causa raiz estrutural em migração (TASK-0218, 02/09/2026, em andamento) | A organização Supabase (plano Free) estourou 403% do limite mensal de saída (20GB usados / 5GB) e entrou em restrição — causa raiz: `GET /api/knowledge-base` mandava o objeto inteiro (chegou a ~12MB numa tenant, quase tudo foto de produto em base64) toda vez que o painel recarregava, mesmo sem lead real. Corrigido cache condicional por ETag nessa rota (304 sem corpo quando o dado não mudou) — mitigação de payload, não elimina a causa raiz. **TASK-0218 ataca a causa raiz de verdade**: as fotos de produto/variante/antes-depois/1º-contato saem do jsonb `knowledge_base` e vão pro Supabase Storage (mesmo padrão já usado por vídeo, `server/services/knowledgeBaseImageStore.ts`), com fallback de leitura pro Base64 legado durante a transição — ver registro "TASK-0218" em "Mudanças recentes relevantes" abaixo. Backend/runtime/frontend/testes de segurança/script de migração já implementados (7 commits na branch); **falta rodar o dry-run real do script contra produção e medir o ganho real por tenant** antes de considerar o incidente encerrado. Auditoria por tamanho real de tabela (`pg_total_relation_size`) confirmou que `knowledge_base` (27MB) era disparado o maior consumidor. |
| Catálogo público por tenant | ✅ Feito (migration aplicada, dado corrigido) | `/catalogo/:slug` lê produtos ativos e preços vigentes da `knowledge_base`, expõe somente campos comerciais e mantém regras internas fora do payload. Migration `0042_public_catalog.sql` aplicada em produção (23/08). **Bug real corrigido (23/08):** o opt-in/contato da Monique tinha sido gravado via SQL direto no tenant errado (`11111111-...`, renomeado pra "Clic Piscinas (Meta)" em 18/08) em vez do tenant real (`8a786c2a-...`, slug `monique-teste`) — corrigido, e uma aba **Catálogo** nova no painel (`PublicCatalogSettings.tsx` + `GET/PUT /api/public-catalog-settings`, escopado por `tenantOf(req)`) elimina essa classe de erro daqui pra frente. Endpoint usa rate limit próprio. |
| Pagamentos | ❌ Não existe (gateway) | Nenhum provedor real (Stripe/PIX/etc). Hoje é um campo `payment_status` que um operador humano marca manualmente (card de Escalonamentos, kind `payment_proof`), com a IA lendo o comprovante só como dica, nunca confirmando sozinha. Desde 19/08/2026 essa confirmação já vira um registro real no Financeiro (`financial_transactions`), mas continua sendo *registro*, não *cobrança* — nada aqui move dinheiro de verdade. |
| Observabilidade / error tracking | ⚠️ Parcial — sem serviço externo, mas com painel admin real desde 27/08/2026 (doc anterior estava desatualizada, não mencionava isto) | Ainda zero Sentry/Pino/serviço externo (decisão deliberada). Alertas de admin (push + opcionalmente WhatsApp pro `admin_alert_phone`, ver linha "Notificações (painel de comando)" abaixo pra configuração por tenant): erro de sistema genérico (`systemErrorAlertService.ts`, issue #111) e sessão Baileys/Evolution caindo (`evolutionConnectionAlertJob.ts`, 24/08/2026). Separado disso, desde 27/08/2026 (commit `e2892b0`, "feat: adiciona logs técnicos auditáveis por tenant") existe um painel admin real de **visibilidade sem alerta**: `logStructured`/`withStructuredLog` (`server/services/structuredLog.ts`) já instrumenta `autoReply.ts`, `googleCalendar.ts`, `appointmentStore.ts` e `webhooks.ts`, gravando falhas como `system_incidents` (Postgres, RLS por tenant, dedupe por `sourceKey`, com contagem de ocorrências e workflow revisar/resolver/arquivar) exibidos em **Logs do Sistema** (`SystemLogsPanel.tsx`, `GET/POST /api/system-incidents*`). Não é alerta proativo (o admin precisa abrir a tela), mas já tira "grep manual no Render" da única forma de descobrir um erro. TASK-0196 (01/09/2026) ensinou a classificação a reconhecer o esgotamento de cota/crédito pré-pago do Gemini (`RESOURCE_EXHAUSTED`/"prepayment credits"/"quota exceeded") como incidente `critical` + categoria `integration` com ação sugerida explícita — antes caía como `medium` genérico, indistinguível de qualquer erro isolado, apesar de ser o incidente documentado como mais recorrente e mais grave (derruba TODAS as chamadas Gemini do projeto, todos os tenants, ao mesmo tempo). Cobertura ainda não chega a `server/gemini.ts` fora desses 4 call sites, nem a fluxos de pagamento/escalonamento/`googleSheetsSync.ts` — ver gap #3 abaixo. |
| Testes & CI | ✅ Feito | 190 arquivos de teste e 995 testes na validação local da TASK-0102 em 26/08/2026; `.github/workflows/ci.yml` roda lint+test+build em toda PR |
| Envio real de WhatsApp | ✅ Feito | Meta Cloud API (`metaSend.ts`) e Evolution API (`evolutionSend.ts`) ambos batem em endpoints reais |
| Jornada do paciente/cliente (histórico cronológico por contato) | ✅ Feito (08/09/2026, TASK-0357; gap de cobertura corrigido em 12/09/2026, TASK-0404), sem backfill | Antes desta tarefa não existia, em lugar nenhum, um histórico durável por contato — `appointments`/`crm_lead_state` são overwrite-only (PK `(tenant_id, phone)`), cada novo agendamento/mudança de estágio apaga o rastro do anterior. Agora `appointment_journey_events`/`crm_lead_stage_history` (migration `0080`, append-only, mesmo padrão de `escalation_audit_events`) gravam created/rescheduled/cancelled/completed/payment_verified e toda transição de estágio do CRM, expostos em `GET /api/conversations/:phone/journey` e renderizados como timeline na "Ficha do Contato" (`ContactJourneyTimeline.tsx`). **Sem backfill**: só eventos gravados a partir deste deploy aparecem — histórico anterior não é reconstruído. **Achado real (TASK-0404):** remarcar/cancelar pelo widget de Agenda (`server/routes/googleCalendar.ts`) nunca registrava `rescheduled`/`cancelled` aqui — só o caminho da IA (`autoReply.ts`) gravava; corrigido, as duas rotas agora registram também. |
| Notificações (painel de comando) | ✅ Feito (12/09/2026, TASK-0396 + TASK-0399) | Antes disso, `admin_alert_phone` (número que recebe alertas operacionais reais via WhatsApp) só dava pra configurar via SQL direto no Supabase — achado real: alertas de um tenant chegando misturados no número de outro. Aba **Notificações** (`NotificationsSettingsPanel.tsx`) com duas sub-abas: **Alertas internos** (`AlertSettingsPanel.tsx`, `GET/POST /api/alert-settings`) — número + liga/desliga por tipo dos 5 alertas administrativos (`agent_paused`/`evolution_disconnected`/`system_error`, sempre `true` por padrão; `escalation`/`payment_pending`, TASK-0399, default `false` de propósito — foram removidos do WhatsApp na TASK-0298 por reclamação real de um tenant, então reativar por padrão reproduziria o mesmo incômodo); e **Mensagens automáticas pro cliente** (`CustomerNotificationSettingsPanel.tsx`, `GET/POST /api/customer-notification-settings`) — liga/desliga e parâmetros de horário/antecedência (`tenants.customer_notification_preferences`, migration `0089`) pros 3 comportamentos que antes eram hardcoded pra todo tenant: lembrete de agendamento (`reminderJob.ts`), retomada de conversa parada fora da janela de 24h (`operatorFollowUpService.ts`) e reengajamento automático do funil (`pendingFollowUpJob.ts`/`webhooks.ts`). Todo default reproduz exatamente a constante hardcoded de antes — nenhum tenant muda de comportamento sem entrar na tela. **Pendência real**: os templates Meta `escalonamento_alerta`/`pagamento_pendente_alerta` não estão confirmados como aprovados no Meta Business Manager — sem isso, tenants no canal Meta que ligarem essas duas preferências não recebem de verdade (tenants Evolution funcionam de imediato, texto livre sem depender de template). |
| Impersonação (saas_admin "acessa como" um operador) | ✅ Feito (09/09/2026, TASK-0363) | Antes só existia o seletor de EMPRESA (`Header.tsx`) — nenhum jeito de agir/ver como um operador específico quando um tenant tem vários. `POST /api/admin/operators/:id/impersonate` (`requireRole('saas_admin')`) troca o mesmo cookie único de sessão (`universo_session`) pela identidade do operador alvo (JWT com `impersonatedBy: <id do saas_admin>`, expiração de 2h — mais curta que o login normal de 24h), nunca outro `saas_admin` (bloqueado por design) nem o próprio chamador. `POST /api/auth/end-impersonation` restaura a sessão original, revalidando o saas_admin contra o Postgres. Toda troca (início/fim) é auditada em `operator_impersonation_events` (migration `0081`, append-only, mesmo padrão de `escalation_audit_events`) — falha na auditoria BLOQUEIA a troca de sessão (diferente da jornada do contato acima, que é best-effort). Botão "Acessar como" em `SaaSAdminDashboard.tsx`; faixa de aviso persistente + "Voltar para admin" em `App.tsx`. RLS do Postgres continua só por `tenant_id` — impersonação é inteiramente uma troca de identidade na camada de aplicação, sem mudança na granularidade de isolamento de dados. |

## Gaps conhecidos que valem engenharia (priorizados)

1. **SSE single-instance** (`conversationEvents.ts`) — bloqueia escalar horizontalmente sem perder atualização em tempo real pra parte dos usuários. Fix: Postgres `LISTEN/NOTIFY` ou Redis pub/sub.
2. ~~`FinancialDashboard.tsx` mockado sem aviso~~ / ~~`OperatorCRM.tsx` mockado / sem ponte com o Financeiro~~ — ambos resolvidos, ver linha "Frontend saindo do localStorage" acima.
3. **Observabilidade ainda é visibilidade passiva, não alerta ativo** — desde 27/08/2026 existe `system_incidents`/**Logs do Sistema** (ver linha "Observabilidade" acima), e desde TASK-0196 (01/09/2026) o esgotamento de cota do Gemini já é classificado como `critical`, mas o admin só descobre abrindo a tela — ninguém é avisado sozinho, diferente dos dois casos que já têm push+WhatsApp (`systemErrorAlertService.ts`/`evolutionConnectionAlertJob.ts`). Fix concreto pro próximo passo: ou um alerta ativo específico pra incidentes `critical` (reaproveitando `adminAlertChannel.ts`), ou pelo menos expandir a cobertura de `withStructuredLog` pra fora de `autoReply`/`googleCalendar`/`appointmentStore`/`webhooks` (faltam `server/gemini.ts` direto, pagamento, escalonamento, `googleSheetsSync.ts`).
4. ~~**RLS não é a barreira real de isolamento**~~ — resolvido em 26/08/2026 (commit `2aea569` + TASK-0083). RLS agora é a barreira ativa (chave publicável + JWT curto por tenant), não só disciplina de código.
5. ~~**Catálogo público e troca de endereço**~~ — migration aplicada, dado corrigido pro tenant certo (`monique-teste`), aba de edição no painel adicionada, fonte/cor corrigidas (o texto ficava "fantasma" no Chrome Android — causa raiz e fix em "Mudanças recentes" 24/08) e **confirmado visualmente pelo dono do produto em produção**. Mensagem pré-preenchida do botão de WhatsApp também virou editável pelo painel (antes era texto fixo no código). Só falta a decisão de negócio de trocar o link usado em anúncios/bio pela Netlify pelo `/catalogo/monique-teste` — não é mais bloqueio técnico.
6. **Pagamento sem provedor real** — bloqueia cobrar cliente novo de forma automática. **Decisão de provedor tomada em 02/09/2026 (ainda sem implementação):** Stripe descartado — não está entre os países suportados pro Paraguai abrir conta comerciante (exigiria constituir entidade nos EUA só pra isso); **Pagopar** escolhido em vez de Bancard direto ou dLocal, por já ter um produto pronto de assinatura/cobrança recorrente (débito automático + retry) rodando sobre a rede da própria Bancard, sem precisar virar comerciante Bancard direto (mais KYC bancário) nem lidar com a complexidade cross-border do dLocal (pensado pra empresa estrangeira sem presença local, não é o caso aqui). Implementação **explicitamente adiada pro futuro** (pedido do dono do produto) — falta abrir a conta comerciante na Pagopar (RUC + dados bancários) antes de qualquer código; quando isso acontecer, entra como um provider de pagamento novo (`server/services/`, migration com tabela de assinatura/cobrança, webhook de confirmação), seguindo o mesmo padrão de isolamento por tenant do resto do sistema.
7. ~~**Central de Qualidade aguardando migration 0040**~~ — migration aplicada no Supabase de produção e tabelas confirmadas via REST; continua pendente apenas a validação funcional ponta a ponta após o deploy do PR.
8. **Controle de acesso/credenciais — gaps de segurança levantados em conversa com o dono do produto (09/09/2026, TASK-0368), registrados pra implementação futura, nenhum bloqueia o produto hoje:**
   - **Sem autenticação de dois fatores (2FA)** — login hoje é só e-mail+senha ou Google. Qualquer role, incluindo `saas_admin`, roda sem segundo fator.
   - **Sem expiração/rotação forçada de senha** — uma senha, uma vez definida, nunca precisa ser trocada por política (só troca voluntária pelo próprio operador ou reset manual por um admin).
   - **Sem UI de auditoria de impersonação** — `operator_impersonation_events` (TASK-0363, ver linha "Impersonação" acima) grava certinho quem impersonou quem e quando, mas só é consultável via SQL/Supabase direto; não existe tela no painel pra um saas_admin revisar esse histórico.
   - Decisão explícita do dono do produto: prioridade atual é deixar o produto pronto primeiro — nenhum destes é bloqueio pra lançamento, ficam registrados aqui pra não se perderem.
9. **Interface do painel majoritariamente não-bilíngue** (achado real, 18/09/2026, TASK-0436 — pedido pra preparar apresentação a cliente paraguaio) — o sistema de idioma (`AppPreferencesContext`/`src/i18n/translations.ts`, seletor PT/ES real no Header, `localStorage`) já existe e funciona, mas só **10 de 51 componentes** (`393` chaves de tradução hoje — contagem real em `translations.ts`, TASK-0442; o "298" registrado aqui antes já estava defasado em relação ao `main` no momento em que essa tarefa começou, que já tinha 318) estão ligados a ele — o resto, cerca de **~29 mil linhas de JSX**, ainda é texto fixo em português. TASK-0436 (fase 1) cobriu o cabeçalho/grade de documentos/diagnóstico da Base de Conhecimento (a tela do print reportado); TASK-0438 (fase 2) cobriu o restante do mesmo arquivo — as 6 seções de edição empilhadas, os 2 modais (wizard de produto, editor de horários) e o rodapé de salvar/publicar — exceto o editor profundo de produto/variante da Seção 3 (só aparece ao clicar num item específico, deixado pra próxima fatia por tamanho). TASK-0442 (19/09/2026) cobriu a fatia sempre visível do `WhatsAppLeadsSim.tsx`/Atendimento (a maior tela do sistema, 7.426 linhas) — toolbar/status do agente, busca e filtros da lista, grupos de espera, barra inferior, cabeçalho da conversa aberta, menu ⋮ de ações (tooltips), banners de status da IA/janela de 24h, composer (emoji/áudio/preview de resposta) e as abas do painel lateral (Ficha do Contato/Análise IA), 75 chaves novas (`chat*`). Boa parte do arquivo já era bilíngue via um padrão local `isSpanish ? 'x' : 'y'` (não este sistema `t()`) — essas partes foram deixadas como estavam, sem duplicar. Deixado de fora por ser menos crítico pra demonstração: o modal "Gatilhos de Anúncio", o modal de feedback supervisionado (Sugerir melhoria/Reportar bug), os botões de simular envio de imagem/PDF (só existem em conversa de teste), a aba "Escalonamentos" por contato (histórico), e banners raros de erro (bloqueio geográfico da Meta, comprovante de pagamento aguardando verificação/confirmação) — deixados intactos de propósito por tocarem o fluxo de pagamento/agendamento, que CLAUDE.md pede cautela extra. Ainda 100% em português fixo: esse editor profundo de produto/variante da Base de Conhecimento, `KnowledgeBaseDocumentation.tsx`/`PromptAuditView.tsx`, os itens acima do Atendimento, e a maioria das ~39 telas restantes. Fix: continuar a mesma mecânica (chave em `translations.ts` pt+es, `useAppPreferences()`/`t()` no componente) tela por tela, priorizando o que aparece em demonstração antes do resto.

## Prontidão da IA por lead — TASK-0462

O selo do cabeçalho deixa de usar apenas `aiBlockedAt`. A avaliação somente de
leitura em `GET /api/conversations/:phone/context` considera pausa global/horário
restrito, bloqueio individual, conversa iniciada pelo operador, pausa humana de
5 minutos (com devolução explícita), geração real no processo, IA configurada,
base publicada, resultado de envio recente e filtros de anúncio/leads. As regras compartilhadas de pausa
são reutilizadas; a política de respostas não muda.

Verde exige também conexão verificada (consulta Evolution com timeout de 3s) e
mensagem recebida do próprio lead nos últimos 15 minutos. Socket `open` sozinho
não comprova sincronização. Ausência dessa evidência é estado incerto, sem declarar
que a conexão caiu. Filtros que dependem do conteúdo da próxima mensagem são
condicionais. O selo de demonstração é explícito para conversas simuladas.

A avaliação expira em 45s; o painel atualiza a cada 30s quando visível, ao retornar
à aba e quando agente/conversa/atividade mudam. A expiração é conferida a cada
segundo. Falha ou avaliação expirada não mantém verde. Não testa envio nem consome
IA para gerar resposta; disponibilidade de crédito ou entrega futura não é garantida
por essa avaliação de condições observadas.

## Diagnóstico de histórico Evolution — 10/11/2026 (TASK-0459)

O servidor aceita `EVOLUTION_HISTORY_PROBE` como solicitação operacional de leitura,
com `tenantId`, `from`, `to` e `expiresAt` em JSON. Desativado por padrão; janela máxima
de 24h e expiração de até 1h. Executa na inicialização, consulta somente a instância
registrada para o tenant e registra contagens/datas da primeira página (até 100 itens),
sem conteúdo, telefone ou chave. Por padrão não importa mensagens, altera sessão ou dispara IA.
TASK-0460: `action: "restart"` e `requestId` explícito permitem retomar somente a
conexão da instância cadastrada (POST `/instance/restart`), sem logout/exclusão.
Reivindicação atômica em `processed_webhook_messages` impede repetição após deploy;
falha de banco impede a operação. Não reenvia mensagens nem chama o webhook/IA.
Serve para decidir se uma recuperação pelo banco da Evolution é possível; total zero
não comprova ausência no celular. Remover/desativar a solicitação após diagnóstico.

## Investigação de mídia e Evolution — 31/10/2026 (TASK-0455)

Estudo e correções em revisão: [ESTUDO-TECNICO-2026-10-31.md](ESTUDO-TECNICO-2026-10-31.md).
O pipeline de mídia deve preservar a chave original da Evolution, separada do telefone
normalizado do CRM. O monitor passa a registrar `api_unavailable` e alertar após a tolerância
existente, inclusive em timeout/HTTP de erro, sem presumir logout. A confirmação de aplicação
da migration 0095, a causa do incidente de 31/10 e o teste ponta a ponta em produção ainda
estão pendentes. A análise de código não equivale a restauração da conexão.

## Mudanças recentes relevantes (não é auditoria completa, só registro)

> Esta seção é um índice compacto, não a narrativa completa — cada linha aponta pro
> `docs/task-registry/TASK-XXXX.md` correspondente pra detalhe completo (decisão, causa raiz,
> arquivos, validação). Compactada em 11/09/2026 (pedido direto do dono do produto, otimização
> de custo de contexto): itens totalmente superados por uma tarefa posterior, ou já 100%
> refletidos na tabela "Estado real por área" acima, foram reduzidos a uma linha ou removidos.
> Itens com risco/pendência ainda em aberto preservam essa informação aqui.

- **20-25/08 — vários (ver task-registry):** série de correções reais no fluxo de agendamento/lembretes: idioma do lembrete por tenant, lembrete disparando antes do horário de abertura, widget de agenda ganhou remarcar/excluir direto no painel, cadastro manual passou a mostrar só horários realmente livres, e um bug confirmado (lembrete com botão falhava fora da janela de 24h da Meta) — corrigido migrando pra template aprovado com botão (`TASK-0057`), ainda pendente de aprovação manual dos templates no Meta Business Manager.
- **25/08 — TASK-0066:** anti-alucinação de horário ganhou camada preventiva (restrição explícita no prompt quando uma ferramenta de agenda já confirmou horário), além do gate reativo existente. Sem telemetria ainda pra medir taxa de disparo do gate reativo.
- **25/08 — TASK-0072/0074/0075/0077:** incidente de cota do Supabase (egress) + gestão de tenants + fix de safe-area no iPhone — ver linha "Custo de infraestrutura" na tabela acima pro estado real.
- **23-24/08 — TASK-0026/0029/0030/0033 (+ Manus.Ai em paralelo):** dois bugs reais de renderização do catálogo público corrigidos (fonte serifada não carregava; títulos ilegíveis por herança de cor no tema escuro do Chrome Android), dado de opt-in gravado no tenant errado corrigido, nova aba **Catálogo** no painel elimina essa classe de erro. `TASK-0027`: `npm run lint` quebrado desde a migração pro Express 5, corrigido num arquivo só. Manus.Ai entregou UX/operação em paralelo (resumo de período na Agenda/Financeiro, shell mobile do Atendimento, agrupamento de cópia de KB) — ver `docs/task-registry/TASK-0025.md`/`TASK-0028.md`/`TASK-0031.md`/`TASK-0032.md`.
- **24/08 — investigação Lucas Gimenes:** sessão Baileys/Evolution caiu sem nenhum alerta (mensagem entregue ponta-a-ponta pelo WhatsApp, mas nenhum webhook chegava no backend). Fix: `evolutionConnectionAlertJob.ts` (alerta push+WhatsApp após 5min fora de `"open"`) — precisa do template `whatsapp_desconectado_alerta` aprovado no Meta pra funcionar de fato.
- **26/08 — TASK-0081/0083/0084/0086/0091/0100/0102/0108:** ativação guiada do tenant; RLS efetivo em produção (ver linha "RLS" na tabela acima pro detalhe do incidente de rollout — boot travado + 8 jobs de fundo quebrados, corrigidos no mesmo dia); reorganização da navegação principal (Agenda/Financeiro separados); fundação de entitlements + planos comerciais (Essencial/Profissional) + central única de controles; identidade canônica de celular brasileiro no Evolution (9º dígito); revisor pré-envio passou a rodar ANTES de qualquer efeito mutável de agenda (achado crítico de auditoria, corrigido no mesmo ciclo).
- **27/08 — Base de Conhecimento:** visualização técnica dos documentos tipados virou formulário visual (perfil/regras/catálogo/variações/mídias/FAQ/anexos/1º contato), com publicação separada do rascunho e botão de Documentação explicando o fluxo `assunto → rascunho → revisão → publicação`.
- **01/09 — TASK-0193/TASK-0196:** Ficha IA repetia informação já enviada (prompt desse endpoint não tinha as regras de estilo do `autoReply.ts`, corrigido); observabilidade ganhou classificação `critical` específica pro esgotamento de cota do Gemini (antes caía como `medium` genérico, indistinguível de qualquer erro isolado) — gap que continua: cobertura de `withStructuredLog` não chega a `server/gemini.ts` fora de 4 call sites, e um incidente `critical` só é visto se alguém abrir o painel (sem alerta ativo).
- **02/09 → 06/09 — TASK-0218 → TASK-0307 → TASK-0327 (arco fechado):** as fotos da Base de Conhecimento saíram do jsonb legado pro Storage (TASK-0218); depois descobriu-se que o sistema tipado novo e o blob legado viviam em paralelo, fora de sincronia — um dado bancário desatualizado sobreviveu isolado no blob (TASK-0307); **TASK-0327 eliminou de vez a tabela legada `knowledge_base`** (migration `0079` aplicada em produção) depois de confirmar que os 3 tenants reais já tinham publicação completa nos documentos tipados — arco encerrado, sem sistema duplo restante.
- **03/09 — TASK-0243/TASK-0249 (achado de segurança, PARCIALMENTE PENDENTE):** `WhatsAppLeadsSim.tsx` gravava histórico completo de conversas reais (incluindo mídia base64 de comprovantes) em `localStorage` sem criptografia — eliminado (TASK-0243, o cache só existia por performance, sem nada dependendo dele). **Ainda pendente:** o mesmo padrão existe pra `saas_auth_token` (JWT de sessão — mais grave que PII, ver TASK-0311 abaixo, este item específico JÁ foi resolvido), `meta_capi_config` (token real da Meta CAPI) e os caches de CRM/financeiro/KB em `App.tsx` — nenhum ainda corrigido, sem helper de criptografia em `src/lib/`. Ver `docs/task-registry/TASK-0249.md` pra recomendação de por onde começar.
- **03/09 — TASK-0220:** Central de Operação por WhatsApp (entregue por sessão local, auditada antes do merge) tinha templates de reabertura de conversa **inventados** e nome do negócio hardcoded — corrigido pra buscar templates reais da WABA do tenant via Graph API.
- **03/09 — TASK-0252/0258/0259/0263/0289/0299/0306:** Disparo em Massa virou módulo opt-in por tenant (antes hard-gated a saas_admin); várias rodadas de enxugamento visual do Atendimento (cards de aviso viram sinais compactos, menu mobile do Header virou gaveta de verdade, popup de Agenda ganha tela cheia no mobile); bug real de "Horários de atendimento não persiste na tela" (efeito sem guard de `currentUser`, mesma classe de bug já corrigida 3x antes no mesmo arquivo).
- **05/09 — TASK-0301:** Atendimento virou a tela padrão do sistema; CRM/Agenda/Financeiro saíram do menu superior, acessíveis só pela caixa de Ferramentas (mobile) — Central "Hoje" excluída (só o checklist de ativação sobreviveu, dentro de Empresas).
- **05/09 — TASK-0311 (segurança, item 1 da TASK-0249 fechado):** token de sessão saiu do `localStorage` (texto puro, roubável por XSS) e virou cookie `httpOnly` (`universo_session`) — corte atômico backend+frontend, viável porque frontend/backend são same-origin. Os outros itens da TASK-0249 (linha acima) continuam pendentes.
- **05/09 — TASK-0313:** backfill de criptografia em repouso (AES-256-GCM) confirmado rodado em produção pra credenciais Evolution/Meta/Instagram — só faltava essa confirmação, o código já existia desde 02/09.
- **12/09 — TASK-0396 + TASK-0399 (arco fechado, ver linha "Notificações (painel de comando)" na tabela acima):** `admin_alert_phone` só dava pra configurar via SQL direto (achado real: alerta de um tenant chegando no número de outro) — ganhou tela própria (TASK-0396), depois virou autonomia completa por tenant (TASK-0399): liga/desliga de escalonamento/pagamento pendente via WhatsApp (antes fixo em push-only desde a TASK-0298) + liga/desliga e parâmetros de horário pras 3 mensagens automáticas pro cliente final que eram hardcoded (lembrete de agendamento, retomada de conversa parada, reengajamento automático do funil). Mesma auditoria (TASK-0396) corrigiu um bug real de rolagem na Base de Conhecimento (`scroll-mt-5` insuficiente pro cabeçalho fixo) — investigação seguinte (TASK-0399) confirmou que a grade de 8 documentos do topo NÃO ficou redundante com os chips inline, mantida como está.
- **12/09 — TASK-0400 + TASK-0402 (achado real reportado ao vivo, mesmo dia):** copy do painel de Notificações reescrita com exemplo concreto por item (TASK-0400) — ao revisar o texto novo, o dono do produto apontou que a explicação da janela de 24h só valia pro canal Meta, e os dois tenants reais hoje (Daniel, Monique) usam Evolution. Investigação confirmou **bug real, não só de texto** (TASK-0402): `operatorFollowUpService.ts` (retomada guiada) e `pendingFollowUpJob.ts` (reengajamento do funil) sempre assumiam canal Meta — pro Evolution, a retomada guiada lançava erro (`POST /api/escalations/:id/operator-reply` falhava com 500 mesmo com a orientação já salva) e o reengajamento automático escalava sem necessidade sempre que o cliente estivesse calado há mais de 24h. Corrigido: os dois agora resolvem o canal real do tenant primeiro (`resolveCredentialsForTenant`) e só aplicam a lógica de janela de 24h quando o canal é de fato Meta — no Evolution, respondem de imediato, sempre.
- **12/09 — TASK-0404 (pedido direto, prints anotados):** reformulação do fluxo de agendamento manual no Atendimento. Cabeçalho da conversa tinha dois ícones de calendário idênticos fazendo coisas diferentes (cadastrar manual vs. abrir Agenda completa) e nenhum dos dois abria a ficha do cliente — os dois saíram; agora um único botão maior abre direto a "Ficha do Contato" (nunca mais "Análise IA" por padrão). O bloco Agendamentos dessa ficha ganhou um botão "Cadastrar" (só quando o contato ainda não tem agendamento ativo) e "editar horário" por agendamento (reaproveita o MESMO endpoint `PATCH /api/google-calendar/events/:eventId/reschedule` já usado no widget de Agenda — nunca uma escrita nova). O modal de cadastro deixou de ser um overlay centralizado cobrindo quase a tela toda no celular e virou painel lateral (desktop) / bottom-sheet (mobile). **Achado real durante a implementação:** remarcar ou cancelar um agendamento pelo widget de Agenda nunca registrava o evento (`rescheduled`/`cancelled`) na jornada do contato (`appointment_journey_events`, ver linha "Jornada do paciente/cliente" acima) — só o caminho da IA fazia isso; corrigido nas duas rotas (`server/routes/googleCalendar.ts`), então a jornada agora fica completa também pra ações feitas pelo operador diretamente na Agenda, não só pela IA.

- **18/09 — TASK-0436 (pedido direto, print real: "o sistema não está todo bilíngue... vou apresentar para uma cliente no Paraguay"):** achado real — o sistema de idioma (seletor PT/ES no Header, `AppPreferencesContext`) já existia e funcionava, mas cobria só 10 de 51 componentes. Fase 1 (desta tarefa): cabeçalho, grade de 8 documentos e diagnóstico de completude da Base de Conhecimento (a tela exata do print) ligados de verdade ao `t()`/`translations.ts`. Ver linha "Interface do painel majoritariamente não-bilíngue" nos gaps conhecidos pro tamanho real do que falta (a maior parte do painel, ~40 telas).
- **18/09 — TASK-0438 (fase 2, continuação direta da TASK-0436):** fechou o restante do próprio `AgentKnowledgeBase.tsx` — as 6 seções de edição empilhadas, os 2 modais (wizard de criação de produto, editor de horários) e o rodapé de salvar/publicar, todos ligados a `t()`/`translations.ts` (163→298 chaves). Deixado de fora por tamanho: o editor profundo de produto/variante dentro da Seção 3 (só aparece ao clicar num item específico do catálogo). Gap 9 atualizado com o novo total.
- **19/09 — TASK-0442 (tradução da tela de Atendimento):** ligou a fatia sempre visível numa demonstração ao vivo do `WhatsAppLeadsSim.tsx` (maior componente do sistema) ao `t()`/`translations.ts` — toolbar/status do agente, busca/filtros/grupos de espera da lista, barra inferior, cabeçalho da conversa aberta, tooltips do menu ⋮, banners de status da IA e da janela de 24h, composer (emoji/áudio/reply preview) e abas do painel lateral (318→393 chaves, +75). Reutilizou chaves genéricas já existentes onde o texto batia exato (`conversations`, `pending`, `schedule`, `active`/`restricted`/`paused`). Não duplicou o padrão local `isSpanish ? 'x' : 'y'` que já cobria boa parte do arquivo — só converteu o que ainda era texto fixo em português. Deixado de fora (documentado em detalhe no gap 9 e no TASK-0442.md): modal "Gatilhos de Anúncio", modal de feedback supervisionado, botões de simular envio (só em conversa de teste), aba de histórico de Escalonamentos por contato, e os banners de erro raros que tocam pagamento/agendamento (bloqueio geográfico Meta, comprovante aguardando verificação).

## Protocolo de sincronização entre agentes

A issue [#758](https://github.com/mosorrilha-crypto/Universo-API-Evo-Hub/issues/758) é o painel canônico de status e handoff entre Manus.Ai, Claude e outras plataformas (v3, rotada da [#504](https://github.com/mosorrilha-crypto/Universo-API-Evo-Hub/issues/504) em 11/09/2026 — 244 comentários em 14 dias — que por sua vez rotou da [#290](https://github.com/mosorrilha-crypto/Universo-API-Evo-Hub/issues/290) em 28/08/2026. #290 e #504 ficam fechadas só como histórico read-only, nunca reabertas pra novo registro). Toda nova conversa de desenvolvimento deve consultar a #758 antes de analisar, editar código, alterar configuração ou escolher uma tarefa. Para gerar um identificador sequencial compartilhado, execute `npm run task:start -- --agent "NomeDaPlataforma" "descrição da tarefa"`; o comando usa um lock local contra colisões, lê o maior `TASK-XXXX` já versionado e cria o próximo registro em `docs/task-registry/`. Ao concluir, o agente deve atualizar esse registro e a #758 com o identificador, resultado, arquivos/commits, validações e pendências. Antes de iniciar outra tarefa, sincronize a `main` para que a sequência permaneça compartilhada pelo Git.

## Docs relacionados (contexto histórico/profundo, não confie neles pro status atual)

- `CLAUDE.md` (raiz) — convenções de código, comandos, e as regras de arquitetura que não mudam com frequência (async error handling, idempotência, multi-tenancy). **Ainda é a referência viva pra "como escrever código aqui"**, só não pra "o que já foi feito".
- `docs/AGENTE-VERTICAL-ARQUITETURA.md` — arquitetura do prompt em camadas do agente (global/tenant/dinâmico). Continua consistente com o código atual, é o doc certo pra entender o design do prompt em detalhe.
- `docs/AGENTE-PROMPT-MONIQUE-CAMPOS.md` — snapshot do conteúdo real do prompt/KB do tenant Monique. É conteúdo editável no painel, não código — sempre reconfirme no Supabase antes de operar em cima dele.
- `docs/PLANO-EVOLUCAO.md` — **histórico de planejamento, desatualizado desde ~06/08/2026.** Descreve "Fase 2 — multi-tenant" como pendente; a auditoria de 19/08 confirma que a maior parte já está feita (ver tabela acima). Mantido só como registro de decisões passadas — não use pra saber o que falta.
- `docs/REVISAO_E_REESTRUTURACAO.md` — **snapshot muito mais antigo, pré-refatoração**, descreve um estado do código (3 backends não integrados, login sem senha real, zero testes) que não existe mais. Mantido só como registro histórico de onde o projeto começou.
- `docs/ORGANIZACAO-COMERCIAL-SEGURANCA-PRIVACIDADE-TENANTS.md` (TASK-0070, 25/08/2026) — **proposta, não implementada**: estrutura comercial de tenant (ciclo de vida/plano, hoje inexistente) e privacidade de dados pessoais dos leads (inventário, consentimento/opt-out, retenção, resposta a incidente). Aprofunda o gap #4 (RLS não é a barreira real) dentro do enquadramento de privacidade. Nenhum item de lá virou código ainda — confira aqui antes de assumir algo como feito.

### Ficha do Contato — campos manuais (TASK-0464, 15/11/2026)

A Ficha do Contato permite editar interesse e próximo passo pelo mesmo endpoint de memória já existente, além das observações. O bloco Acompanhamento manual salva responsável e tarefas com data de retorno no CRM existente; os dados persistem no servidor e não dependem de localStorage. Nenhuma chamada de IA é feita por esses controles. A data registra uma tarefa, não um envio nem uma notificação automática. A edição de interesse/próximo passo usa a memória compartilhada com a Análise IA, não cria campos independentes nem bloqueia futuras atualizações da memória pelo agente.

### Manutenção de dependências — TASK-0465 (15/11/2026)

O projeto usa npm, package-lock.json e npm ci nos pipelines e no Docker; o pnpm-lock.yaml legado divergente foi retirado. Dependências e ações de CI/Docker foram consolidadas a partir de 15 PRs, preservando pinos SHA das ações e os guards/permissões de publicação. Vitest permanece na linha 4.1.12 com o backport de segurança (#847 acompanha a migração principal). Testes E2E da proposta antiga seguem pendentes de ambiente isolado (#846). O ajuste de grupos #842 não foi publicado nem executado como suposta correção de conexão. Restam quatro alertas altos da cadeia Firebase/Firestore/gRPC, acompanhados em #848; não equivalem a quatro falhas exploradas no Universo.

### CRM com dados reais — TASK-0469 (19/11/2026)

Probabilidade ausente ou inválida aparece como "Sem análise", preservando o resultado real de 0%. Novos leads não recebem mais o valor fictício de Gs 3.500. Tarefas exigem data e hora escolhidas pelo operador, persistem um instante ISO e exibem o prazo formatado; textos legados continuam visíveis sem inventar uma data de origem. Falha de gravação conserva o rascunho da tarefa. Ganho é um estado comercial; cobranças passam a ser registradas de forma explícita no Financeiro. Cobranças existentes não são excluídas ou modificadas por esta mudança. Sem migration ou novas chamadas de IA.

### Consumo de IA — TASK-0470 (19/11/2026)

O cliente Groq respeita 429 com pausa por credencial (hash SHA-256) e modelo, usando Retry-After ou o prazo informado no erro; prazo ausente/inválido usa 60 segundos. Estado em memória, limitado a 256 entradas; reinícios perdem a pausa. Não muda planos/cotas nem reenvia mensagens. Se a análise Groq de transcrição já está em pausa, evita chamar Whisper antes de cair para Gemini. Prompts acima de 21.500 caracteres usam fallback Gemini preservando o conteúdo completo, sem cortar regras, histórico ou catálogo. Cache explícito do especialista Gemini só é criado quando a chamada realmente precisa desse provedor.

Telemetria passa a guardar modelo real e thinking_tokens Gemini. O Groq registra usage no cliente, antes da validação de JSON, evitando duplicação nos chamadores e medindo também resultados JSON inválidos já processados pelo provedor. Usa somente o tenant do contexto resolvido. Análises da Ficha IA e transcrições Gemini também são medidas. Leitura de 30 dias paginada, em blocos de 500, com ordenação estável e limite superior de horário. Migração aditiva `20261119234547_llm_usage_model.sql`: não retropreenche modelos nem raciocínio antigos e preserva políticas RLS e o call_site video já presente em produção.

O painel apresenta **estimativa parcial**, com tarifas separadas para Gemini Flash/Flash-Lite e Groq 20B/120B, raciocínio Gemini quando reportado, contagem de chamadas legadas sem modelo e modelos sem tarifa (excluídos do custo). Não representa fatura nem saldo. Whisper, armazenamento de cache, ferramentas e chamadas históricas não instrumentadas continuam fora do valor. Economia de cache é bruta, não líquida do armazenamento. Fontes de preços verificadas: ai.google.dev/gemini-api/docs/pricing e console.groq.com/docs/models em 19/11/2026.

### Intervenção humana no ciclo automático — TASK-0471 (30/11/2026)

Texto e áudio aplicam a pausa de 5 minutos após mensagem manual registrada, renovada por cada envio do operador. A ação explícita de devolver à IA mantém sua função para ciclos novos. O guard compartilhado `autoReplyInterruption.ts` reconsulta estado e mensagens do mesmo tenant/telefone; pausa global, bloqueio individual ou uma nova mensagem manual interrompem o ciclo. Nova intervenção invalida o rascunho, mesmo se houver devolução imediata à IA — ele não volta a ser enviado depois. Falhas de leitura não autorizam envio.

`sendBubbles.ts` revalida antes de indicar digitação e depois do atraso, imediatamente antes de cada texto/botão. O guard também protege respostas a áudio, blocos de primeiro contato (inclusive após upload/retry) e mídia aprovada. A revalidação antes de executar ações de agenda evita iniciar efeitos de um rascunho já cancelado. Se a intervenção acontecer depois de uma ação de agenda, só se tenta compensar ações reversíveis quando não houve entrega; após bolhas entregues ou tentativa de mídia, preserva a agenda e escala para revisão humana. Interrupção não é apresentada como envio concluído nem falha técnica: trace de texto usa `interrupted` e evento usa `skipped_operator_active`.

Não exige migration, não altera autenticação, janela de silêncio nem a duração da pausa. Digitar sem enviar ainda não registra intervenção; mensagens enviadas direto do celular dependem da chegada do eco do provedor. Nenhuma solução consegue recolher uma requisição de envio que o provedor já aceitou: esta proteção atua nas próximas requisições/bolhas pendentes. Caminhos de disparo de campanha e envio explicitamente solicitado pelo operador não recebem esse bloqueio automático.

A validação exigiu atualizar mocks/asserts que já estavam defasados na main `675c7e9`: seletor de contexto e redação enxuta de prompts, upsert idempotente, espera do wrapper assíncrono de webhook, persistência de status de mídia, validação de configuração de webhook e propagação de falha transitória do Storage. Essas adaptações são apenas de testes; nenhuma dessas regras de produção foi alterada nesta tarefa. A falha de retry do Gemini por export ausente no mock foi reproduzida em worktree limpa da main antes de adaptar os testes.
