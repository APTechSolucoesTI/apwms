# WMS Nadel — Plano de Implementação (Etapa 1: Full)

**Data:** 2026-11-27  
**Espec:** `docs/superpowers/specs/2026-11-27-wms-nadel-full-design.md` (aprovado)  
**Repositório:** `D:\Projetos\APWms` (monorepo pnpm, novo)  
**Deploy:** Dokploy via Docker Compose (pelo usuário, não executado aqui)

---

## Como ler este plano

- Blocos A–E são entregues em ordem; dentro de cada bloco as tarefas são sequenciais salvo onde marcado "pode rodar em paralelo".
- Cada tarefa termina com: código compilando, typecheck passando e (quando houver UI) a tela navegável localmente.
- Não executar commit/push/deploy automático; o usuário cuida do Dokploy e do commit.

---

## Bloco A — Base do monorepo e infra (sem UI de negócio ainda)

### Tarefa 0: Conferir o ambiente de execução e marcar a base

**Arquivos:** `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.env.example`, `.gitignore`, `docker-compose.yml`, `docker-compose.dev.yml`

- [ ] Criar `package.json` raiz com `pnpm workspaces` (`apps/*`, `packages/*`), scripts `dev`, `build`, `typecheck`, `test`, `docker:up`.
- [ ] Criar `pnpm-workspace.yaml` com `packages: - apps/* - packages/*`.
- [ ] Criar `tsconfig.base.json` (mesma base do APMAIL: ES2022, NodeNext, strict, noUncheckedIndexedAccess).
- [ ] Criar `.env.example` com variáveis do WMS (`DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `CREDENTIALS_ENCRYPTION_KEY`, `BLING_*`, `ML_*`, `APP_URL`, `WEBHOOK_BASE_URL`, `API_PORT`, `STORAGE_DIR`, `TZ`).
- [ ] Criar `.gitignore` (node_modules, dist, .env, .data, coverage, *.log, .tanstack, docker-compose.override.yml).
- [ ] Instalar pnpm via npx e rodar `pnpm install` na raiz (workspaces vazios OK).
- [ ] Verificar `pnpm -r typecheck` passa (vazio, sem erros).

**Critério de aceitação:** `pnpm install` roda sem erro; `pnpm -r typecheck` sai com código 0.

---

### Tarefa 1: packages/db — cliente Postgres + migrations + tipos

**Arquivos:** `packages/db/package.json`, `packages/db/tsconfig.json`, `packages/db/tsconfig.build.json`, `packages/db/src/index.ts`, `packages/db/src/client.ts`, `packages/db/src/config.ts`, `packages/db/src/crypto.ts`, `packages/db/src/migrate.ts`, `packages/db/migrations/0001_base.sql`, `packages-db/migrations/0002_wms_full.sql`

- [ ] Criar `createDb(databaseUrl)` com Kysely + pg (mesma assinatura do APMAIL).
- [ ] Criar `encryptSecret`/`decryptSecret` (AES-256-GCM, 32 bytes, base64).
- [ ] Migration `0001_base.sql`: `empresas`, `usuarios`, `schema_migrations`.
- [ ] Migration `0002_wms_full.sql`: `produtos`, `produto_composicoes`, `mlb_sku_map`, `remessas_full`, `remessa_itens`, `remessa_volumes`, `integracao_bling`, `integracao_ml`, `config_webhook`, `webhook_events`, `auditoria`.
- [ ] Gerar `packages/db/src/types.ts` com kysely-codegen (ou escrever à mão se codegen não rodar sem banco).
- [ ] Criar `migrate` com advisory lock + checksum (mesmo padrão do APMAIL).
- [ ] Criar `Storage` classe simples para arquivos de etiqueta (PDF/ZPL) em `STORAGE_DIR`.

**Critério de aceitação:** migrations aplicam em banco local de teste; `pnpm --filter @wms/db migrate` roda com código 0.

---

### Tarefa 2: packages/shared — schemas Zod, constants, events, permissions

**Arquivos:** `packages/shared/package.json`, `packages/shared/src/index.ts`, `packages/shared/src/schemas/common.ts`, `packages/shared/src/schemas/webhook.ts`, `packages/shared/src/schemas/bling.ts`, `packages/shared/src/schemas/ml.ts`, `packages/shared/src/constants.ts`, `packages/shared/src/events.ts`, `packages/shared/src/permissions.ts`

- [ ] `ListQuery` / `ListResult<T>` (contrato de listagem paginada, idêntico ao APMAIL).
- [ ] Schemas de produto Bling: `codigo`, `nome`, `tipo`, `situacao`, `formato`, `unidade`, `gtin`, `localizacao`, `saldo_fisico`, `saldo_virtual`.
- [ ] Schemas de composição: `produto_pai_id`, `componente_id`, `quantidade`, `tipo_estoque`, `lancamento_estoque`.
- [ ] Schemas de MLB: `mlb_id`, `sku`, `produto_id`, `tipo_integracao`.
- [ ] Schemas de remessa Full: `id_remessa_ml`, `status`, `itens`, `volumes`, `nf_numero`, `status_wms`.
- [ ] Schemas de webhook: `eventId`, `date`, `version`, `event`, `companyId`, `data`.
- [ ] `QUEUE_NAMES` do WMS: `wms-sync-bling`, `wms-sync-ml`, `wms-webhook-bling`, `wms-webhook-ml`, `wms-imprimir-etiquetas`.
- [ ] `ServerEvents` / `ClientEvents` do Socket.IO (ex.: `remessa:status-changed`, `separacao:item-conferido`).
- [ ] Permissões de tela: `wms.produtos.view`, `wms.produtos.manage`, `wms.full.view`, `wms.full.manage`, `wms.config.view`, `wms.config.manage`.

**Critério de aceitação:** `pnpm --filter @wms/shared build` gera `dist/`; `typecheck` passa.

---

### Tarefa 3: apps/api — esqueleto Fastify, auth, recursos, webhooks genéricos

**Arquivos:** `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/api/tsconfig.build.json`, `apps/api/Dockerfile`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/src/env.ts`, `apps/api/src/authz/context.ts`, `apps/api/src/plugins/auth.ts`, `apps/api/src/modules/resources.ts`, `apps/api/src/modules/webhooks.ts` (genérico), `apps/api/src/modules/health.ts`

- [ ] `buildApp()` com Fastify, helmet, sensible, cookie, rate-limit, swagger, zod type provider (mesmo padrão APMAIL).
- [ ] `env.ts` com Zod schema validador de variáveis.
- [ ] `context.ts`: `RequestContext`, `ApiError`, `requireAuth`, `requireTenant`, `requireTenantAdmin`.
- [ ] `plugins/auth.ts`: sessão/token (hash SHA-256), `contextForToken`.
- [ ] `modules/resources.ts`: `Resources` (db, redis, queues, io, env).
- [ ] `modules/webhooks.ts`: endpoint genérico `/webhooks/:provider` que valida HMAC, grava evento com idempotência, enfileira job. Recebe Bling e ML.
- [ ] `modules/health.ts`: `GET /api/health`.
- [ ] Socket.IO com autenticação por cookie e rooms por usuário/empresa.

**Critério de aceitação:** API sobe em `localhost:3001`; `GET /api/health` retorna `{status:"ok"}`; endpoint de webhook aceita POST e retorna 200.

---

### Tarefa 4: apps/worker — esqueleto BullMQ + Redis + filas

**Arquivos:** `apps/worker/package.json`, `apps/worker/tsconfig.json`, `apps/worker/tsconfig.build.json`, `apps/worker/Dockerfile`, `apps/worker/src/index.ts`, `apps/worker/src/env.ts`, `apps/worker/src/queues.ts`

- [ ] `createQueues` com prefixo `wms` e BullMQ (IDs com `~` no lugar de `:`, padrão APMAIL).
- [ ] Worker genérico que consome filas e executa handlers por nome de fila.
- [ ] Heartbeat e healthcheck simples.
- [ ] `Emitter` do socket.io para notificar a API em tempo real.

**Critério de aceitação:** worker inicia, conecta ao Redis, filas criadas com prefixo `wms`.

---

### Tarefa 5: apps/web — esqueleto React + Vite + TanStack Router + Tailwind + shadcn

**Arquivos:** `apps/web/package.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/styles.css` (tokens WMS), `apps/web/src/main.tsx`, `apps/web/src/routes/__root.tsx`, `apps/web/src/routes/_app.tsx`, `apps/web/src/routes/login.tsx`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/auth.ts`, `apps/web/src/components/ui/*` (shadcn base)

- [ ] Tokens de cor WMS (azul noite `#0D2B5E`, azul petróleo `#137A98`, ciano `#00C2CB`, temas claro/escuro) — mesmos do APMAIL.
- [ ] shadcn/ui: button, input, label, card, dialog, sheet, dropdown-menu, sonner, badge, skeleton, table, scroll-area.
- [ ] Roteamento TanStack Router com layout `_app` (shell com sidebar + navegação).
- [ ] `api.ts` client igual ao APMAIL (`fetch('/api' + path)`, `credentials: 'same-origin'`, `ApiError`).
- [ ] Tela de login simples (email/senha) que seta sessão.
- [ ] Proxy Vite `/api` → `http://127.0.0.1:3001`.

**Critério de aceitação:** `pnpm --filter @wms/web dev` sobe em `localhost:5173`; login renderiza; navegação entre `/login` e uma rota protegida funciona.

---

### Tarefa 6: docker-compose.dev.yml + docker-compose.yml

**Arquivos:** `docker-compose.yml`, `docker-compose.dev.yml`

- [ ] Serviços: `postgres` (17-alpine), `redis` (7-alpine, AOF/noeviction), `migrate` (job one-shot), `api` (Fastify), `worker` (BullMQ), `web` (nginx + build estático).
- [ ] Volumes exclusivos: `pgdata`, `redisdata`, `storage`.
- [ ] Healthchecks em todos os serviços permanentes.
- [ ] `docker-compose.dev.yml` com portas mapeadas para localhost (5432, 6379, 3001, 5173, 80).
- [ ] Não-root em containers onde fizer sentido.

**Critério de aceitação:** `docker compose -f docker-compose.dev.yml up -d` sobe todos os serviços (se Docker estiver disponível); senão, os arquivos estão corretos e prontos para Dokploy.

---

**Checkpoint Bloco A:** `pnpm -r build` passa; `docker compose -f docker-compose.dev.yml up -d` sobe (ou arquivos prontos); API + web + worker se conectam a Postgres/Redis.

---

## Bloco B — Sincronização Bling (produtos, kits, estoque, localizações)

### Tarefa 7: API — rotas de integração Bling (OAuth + sincronização)

**Arquivos:** `apps/api/src/modules/bling.ts`, `apps/api/src/modules/bling/sync.ts`, migrations eventuais

- [ ] `GET /api/integrations/bling` — status da integração (conectado/desconectado, últimos sync).
- [ ] `POST /api/integrations/bling/connect` — inicia fluxo OAuth (guarda client_id/secret, redirect URI).
- [ ] `GET /api/integrations/bling/callback` — recebe código, troca por access_token/refresh_token, criptografa e armazena em `integracao_bling`.
- [ ] `POST /api/integrations/bling/sync` — dispara job `wms-sync-bling` (puxar produtos, estruturas, saldos).
- [ ] `GET /api/produtos` — listar produtos locais com filtros (busca por SKU/nome, tipo, formato).
- [ ] `GET /api/produtos/:id/estrutura` — componentes do kit.
- [ ] `GET /api/produtos/:id/saldo` — saldo por depósito.
- [ ] `GET /api/mlb-sku` — listar mapeamentos MLB ↔ SKU.

**Critério de aceitação:** endpoints respondem; sync grava produtos/estruturas/saldos no banco local.

---

### Tarefa 8: Worker — job `wms-sync-bling` (puxar do Bling)

**Arquivos:** `apps/worker/src/handlers/sync-bling.ts`

- [ ] `GET /produtos` com paginação (`pagina`, `limite`, `criterio=5` todos).
- [ ] Para cada produto: gravar `produtos` (id_bling, codigo, nome, tipo, situacao, formato, unidade, gtin, imagem_url, categoria_id, ncm, localizacao, saldo_fisico, saldo_virtual).
- [ ] Para produtos `formato=E`: `GET /produtos/estruturas/{id}` e gravar `produto_composicoes`.
- [ ] `GET /estoques/saldos` em lotes de 100 IDs para atualizar saldos.
- [ ] `GET /depositos` para popular depósitos.
- [ ] `GET /anuncios?tipoIntegracao=MercadoLivre` + `GET /anuncios/{id}` para preencher `mlb_sku_map`.
- [ ] Tratar 403 (escopo insuficiente) com mensagem clara.
- [ ] Gravar eventos em `webhook_events` com idempotência.

**Critério de aceitação:** após sync, banco local tem produtos, estruturas de kits, saldos e mapeamentos MLB↔SKU preenchidos.

---

### Tarefa 9: Webhook Bling — receptor e atualização em tempo real

**Arquivos:** `apps/api/src/modules/webhooks.ts` (específico Bling), `apps/worker/src/handlers/webhook-bling.ts`

- [ ] Endpoint `/webhooks/bling` valida HMAC `X-Bling-Signature-256`.
- [ ] Eventos `product.created/updated/deleted` → atualizar `produtos`.
- [ ] Eventos `stock.created/updated` → atualizar saldos/localizações.
- [ ] Evento `virtual_stock.updated` → atualizar saldo virtual (vínculo complexo → re-sync se >200 vinculados).
- [ ] Idempotência por `eventId`; não reprocessar evento já visto.
- [ ] Emitir Socket.IO `produto:atualizado` / `estoque:atualizado` para rooms da empresa.

**Critério de aceitação:** webhook recebe payload de teste, valida assinatura, grava evento, atualiza banco, emite socket.

---

### Tarefa 10: Web — telas de produtos e configuração Bling

**Arquivos:** `apps/web/src/routes/_app.produtos.tsx`, `apps/web/src/routes/_app.produtos_.$id.tsx`, `apps/web/src/routes/_app.settings.bling.tsx`, componentes de listagem/card

- [ ] Listagem de produtos (ConfigurableTable padrão APMAIL): busca por SKU/nome, filtro por tipo/formato, paginação.
- [ ] Detalhe do produto: imagem, SKU, nome, tipo, situação, formato, localização WMS, saldo físico/virtual, componentes (se kit).
- [ ] Tela de configuração Bling: conectar OAuth, status, disparar sync manual, ver último sync.
- [ ] StatusBadge para `situacao` (ativo/inativo) e `formato` (simples/kit/composição).

**Critério de aceitação:** usuário consegue ver produtos, buscar por SKU, ver estrutura de kit, configurar integração Bling.

---

**Checkpoint Bloco B:** sincronização Bling funciona (manual e webhook), produtos/kits/estoque locais estão atualizados, telas de produtos e config renderizam.

---

## Bloco C — Integração Mercado Livre (remessa Full, itens, etiquetas)

### Tarefa 11: API — rotas de integração ML (OAuth + remessas)

**Arquivos:** `apps/api/src/modules/ml.ts`, `apps/api/src/modules/ml/remessas.ts`

- [ ] `GET /api/integrations/ml` — status da integração ML.
- [ ] `POST /api/integrations/ml/connect` — iniciar OAuth ML.
- [ ] `GET /api/integrations/ml/callback` — trocar código por tokens, criptografar, armazenar em `integracao_ml`.
- [ ] `GET /api/remessas-full` — listar remessas locais (Pedido X, data, status, progresso).
- [ ] `GET /api/remessas-full/:id` — detalhe com itens e volumes.
- [ ] `POST /api/remessas-full/importar` — importar remessas do ML (job `wms-sync-ml`).
- [ ] `GET /api/remessas-full/:id/etiquetas` — listar etiquetas baixadas (PDF/ZPL).
- [ ] `POST /api/remessas-full/:id/baixar-etiquetas` — disparar job de download.

**Critério de aceitação:** endpoints respondem; integração ML conectável.

---

### Tarefa 12: Worker — job `wms-sync-ml` (importar remessas Full)

**Arquivos:** `apps/worker/src/handlers/sync-ml.ts`

- [ ] Chamar rotas de inbound fulfillment do ML (rotas candidatas a validar: `/stock/fulfillment/operations/inbound` ou equivalente).
- [ ] Para cada remessa: gravar `remessas_full` (id_remessa_ml, status, data, agendamento CD, destino).
- [ ] Para cada item: gravar `remessa_itens` (inventory_id, sku, mlb_id, título, EAN, qtd_solicitada, qtd_confirmada, bin, status_item).
- [ ] Resolver `mlb_id` → `sku` via `mlb_sku_map` (produtos já sincronizados do Bling).
- [ ] Baixar etiquetas de produto e de volume (PDF/ZPL) quando disponíveis, gravar em `STORAGE_DIR`, salvar URL em `remessa_volumes`.

**Critério de aceitação:** remessas Full do ML aparecem no WMS com itens, volumes e etiquetas vinculadas.

---

### Tarefa 13: Webhook ML — receptor e atualização de remessas

**Arquivos:** `apps/worker/src/handlers/webhook-ml.ts`

- [ ] Endpoint `/webhooks/ml` valida assinatura ML (formato a confirmar).
- [ ] Evento de operação de estoque/inbound → atualizar status da remessa em `remessas_full`.
- [ ] Idempotência por id do evento ML.
- [ ] Emitir Socket.IO `remessa:atualizada`.

**Critério de aceitação:** webhook de teste do ML atualiza status da remessa local.

---

### Tarefa 14: Web — tela de remessas Full e impressão de etiquetas

**Arquivos:** `apps/web/src/routes/_app.full.tsx`, `apps/web/src/routes/_app.full_.$id.tsx`, `apps/web/src/routes/_app.full-imprimir.tsx`, componentes

- [ ] Dashboard Full: lista de remessas (Pedido X, data, status, progresso da separação, ação iniciar).
- [ ] Detalhe da remessa: tabela de itens (SKU, MLB, título, EAN, qtd solicitada/confirmada/coletada, bin, status), volumes com etiquetas.
- [ ] Modal de impressão: preview do modelo de etiqueta (PDF/ZPL) que o ML trouxe, botão imprimir.
- [ ] StatusBadge para status da remessa (rascunho, separando, conferido, nf_emitida, enviado, concluído).

**Critério de aceitação:** usuário vê remessas, entra no detalhe, imprime etiquetas pelo WMS (sem entrar no ML).

---

**Checkpoint Bloco C:** remessas Full importadas do ML, itens e volumes visíveis, etiquetas baixadas e impressíveis, webhook ML atualiza status.

---

## Bloco D — Wizard de separação (coletor PWA) e painel de acompanhamento

### Tarefa 15: API — rotas do wizard de separação

**Arquivos:** `apps/api/src/modules/separacao.ts`

- [ ] `GET /api/separacao/remessa/:id/itens` — lista ordenada de itens para separar (sugestão de menor caminho entre bins, se mapa disponível).
- [ ] `POST /api/separacao/item/:id/conferir` — registrar conferência de um item (qtd coletada, ok/erro, bin, timestamp).
- [ ] `POST /api/separacao/item/:id/voltar` — desfazer último passo de um item (não cancela a remessa).
- [ ] `POST /api/separacao/remessa/:id/conferir-final` — conferir toda a remessa contra a lista; só libera se qtd_coletada == qtd_confirmada para todos os itens.
- [ ] `POST /api/separacao/remessa/:id/nf` — registrar número da NF (etapa obrigatória antes de concluir).
- [ ] `POST /api/separacao/remessa/:id/concluir` — marcar remessa como concluída (financeiro lança estoque).

**Critério de aceitação:** fluxo completo de conferência funciona, com validação de quantidades e bloqueio se não bater.

---

### Tarefa 16: Worker — jobs de separação e notificações

**Arquivos:** `apps/worker/src/handlers/separacao.ts`

- [ ] Job para processar conferência de item (atualizar `remessa_itens.qtd_coletada`, `status_item`).
- [ ] Job para conferência final (validar todos os itens, liberar/ bloquear emissão de NF).
- [ ] Notificações: quando um item é conferido com erro, notificar responsável; quando remessa é concluída, notificar financeiro.

**Critério de aceitação:** conferência de item e conferência final funcionam via filas; notificações são criadas.

---

### Tarefa 17: Coletor (PWA) — wizard de separação

**Arquivos:** `apps/web/src/routes/_app.coletor.tsx`, `apps/web/src/routes/_app.coletor_.$id.tsx`, componentes de câmera/leitura (se aplicável), manifest.webmanifest

- [ ] Tela inicial do coletor: selecionar remessa Full para separar.
- [ ] Wizard passo a passo: mostrar item atual (foto do produto, SKU, título, EAN, qtd, bin).
- [ ] Checkbox verde (confere) / vermelho (errou etiqueta).
- [ ] Para kits: mostrar componentes um por um; só avança quando todos coletados.
- [ ] Para mangueira por metros: campo livre de metros + "por que".
- [ ] Botão "Voltar" (desfazer passo, não cancela).
- [ ] Foto do produto (do `imagem_url` do Bling).
- [ ] Indicador de progresso da remessa.
- [ ] PWA: manifest, instalável no Android, funciona offline para leitura de itens já carregados.

**Critério de aceitação:** coletor consegue navegar pelo wizard, conferir itens (verde/vermelho), voltar, e concluir separação.

---

### Tarefa 18: Web — painel de acompanhamento (PC)

**Arquivos:** `apps/web/src/routes/_app.dashboard.tsx`, `apps/web/src/routes/_app.admin.tsx` (configurações gerais)

- [ ] Dashboard: lista de remessas com status, progresso, responsável, data.
- [ ] Tela de configurações gerais: cadastrar webhooks Bling e ML (URL, segredo, escopo, ativo/inativo), testar conexão, histórico de eventos recebidos.
- [ ] Socket.IO em tempo real: quando status muda no backend, o painel atualiza sem recarregar.

**Critério de aceitação:** painel acompanha remessas em tempo real; configurações de webhook salvam e testam.

---

**Checkpoint Bloco D:** wizard funciona no coletor (PWA), painel PC acompanha em tempo real, conferência final bloqueia se quantidades não baterem, configurações de webhook funcionam.

---

## Bloco E — Polish, deploy e entrega

### Tarefa 19: Polish de UX e responsividade

- [ ] Validar em 390×844 (mobile coletor), 768×1024 (tablet), 1440×900 (desktop).
- [ ] Estados: loading, vazio, erro, sem permissão (padrão APMAIL 7.6).
- [ ] Tooltips e confirmações destrutivas.
- [ ] Tema claro/escuro.

**Critério de aceitação:** telas navegáveis e responsivas nos três breakpoints.

---

### Tarefa 20: Testes e validação

- [ ] Testes unitários de schemas Zod (produtos, remessas, webhooks).
- [ ] Teste de validação de HMAC do webhook Bling.
- [ ] Teste de conferência final (bloqueia se qtd não bate).
- [ ] `pnpm -r test` passa.

**Critério de aceitação:** suíte de testes verde.

---

### Tarefa 21: Documentação de operação e entrega

- [ ] `docs/OPERACAO-WMS-FULL.md`: como configurar webhooks Bling/ML, como rodar em dev, como fazer deploy no Dokploy.
- [ ] `.env.example` preenchido com exemplos.
- [ ] README do projeto WMS Nadel.

**Critério de aceitação:** documentação entregue; usuário consegue rodar `docker compose -f docker-compose.dev.yml up -d` e acessar o sistema.

---

## Ordem e checkpoints

| Bloco | O que entrega | Testável por |
|-------|--------------|--------------|
| A | Monorepo, infra, API, worker, web base | `pnpm install`, `docker compose up`, `/api/health` |
| B | Sync Bling (produtos, kits, estoque, localizações, webhook) | Telas de produtos, banco preenchido |
| C | Integração ML (remessas, itens, etiquetas, webhook) | Dashboard Full, impressão de etiquetas |
| D | Wizard coletor + painel acompanhamento + configurações | Coletor PWA, conferência final, Socket.IO |
| E | Polish, testes, documentação | Testes verdes, responsividade, docs |

**Não executar branches concorrentes:** blocos compartilham banco, filas e sessão; entregar em ordem.

**Não commit/push/deploy automático:** o usuário faz commit e cuida do Dokploy.

---

Quando você aprovar este plano, inicio a **Tarefa 0** (scaffold do monorepo) e avanço bloco por bloco. Quer alguma alteração na ordem ou escopo antes de eu começar?
