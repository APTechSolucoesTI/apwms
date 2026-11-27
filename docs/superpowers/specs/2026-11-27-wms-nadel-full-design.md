# WMS Nadel — Design da Etapa 1: Fluxo Full (Separação e Envio ao Mercado Livre)

**Data:** 2026-11-27  
**Estado:** aguardando aprovação do usuário  
**Público:** equipe de expedição/produção da Nadel (coletor Android + painel PC)  
**Autor:** Claude Opus 5.5 (apenas propostas; decisões do usuário marcadas explicitamente)

---

## 1. Objetivo e por quê

Automatizar o **processo Full da Nadel**: separação de estoque no galpão e envio ao Centro de Distribuição (CD) do Mercado Livre.

Hoje a pessoa de expedição entra no Mercado Livre, baixa a lista de separação, cruza com endereços de estoque (etapa 03 feita hoje com ChatGPT), imprime etiquetas no portal do ML e confere manualmente. O WMS se torna a **única fonte da verdade** do Full:

- A "lista de separação" **aparece dentro do WMS** (não mais fora).
- O pessoal da produção segue um **wizard passo a passo** no coletor Android (webapp responsivo/PWA).
- O WMS importa a remessa do ML, resolve **SKU → MLB → bin/localização**, baixa as etiquetas (produto e volumes) e as disponibiliza para impressão no painel.
- A produção **não precisa mais entrar no ML**: tudo acontece dentro do WMS.
- Integração **100% via webhook** (Bling e ML) para estoque e produtos nunca ficarem desencontrados.
- O WMS é a **localização forte**: permite **+1 localização por produto** (o Bling não permite) e armazena o bin/etiqueta localmente.

---

## 2. Escopo da Etapa 1

### 2.1 Dentro do escopo

| Item | O que o WMS faz |
|------|-----------------|
| **Catálogo Bling** | Puxar produtos, composição/kits (estrutura + componentes), estoque por depósito e localizações (bins). Sincronização inicial + webhook contínuo. |
| **MLB ↔ SKU** | Correlacionar anúncios do Mercado Livre (MLB) com o SKU do produto no Bling, pois um mesmo produto vende com vários MLBs. |
| **Remessa Full (ML)** | Importar remessa/envio inbound do ML, listar itens (inventory_id, SKU, título, EAN, qtd solicitada vs confirmada), volumes/caixas e prazos de agendamento no CD. |
| **Etiquetas** | Baixar etiquetas de produto (para colar sobre o código de barras NADEL) e etiquetas de volume/caixa master (PDF/ZPL), disponibilizar no painel com preview e botão de imprimir. |
| **Wizard de separação** | Coletor Android (PWA): passo a passo do fluxo Full; seleção do pedido Full; exibição do mapa/caminho do estoque (ideal: menor caminho entre bins); foto do produto; checkbox verde/vermelho conforme confere; apoio a kits (apita item a item), unidades simples e mangueira por metros (confirmação livre). |
| **Botão voltar/desfazer** | No coletor, voltar um passo sem cancelar e recomeçar do zero. |
| **Confira e registre** | Confirme o separado contra a lista do ML e registre quantidades; o WMS só libera a etapa de emissão de NF quando as contagens batem. |
| **Painel PC** | Acompanhamento: Pedido X — data — status — itens — progresso da separação. |
| **Configurações gerais** | Tela para cadastrar/configurar webhooks do Bling e do ML, URLs, segredos e escopos. |
| **Banco + filas** | PostgreSQL (fonte da verdade), Redis + BullMQ (jobs: sincronização, webhooks, impressão), migrations versionadas. |
| **Deploy** | Docker Compose (Postgres, Redis, API, worker, web/nginx) pronto para Dokploy. |

### 2.2 FORA do escopo da Etapa 1

- Outros fluxos WMS (saída, recebimento, transferência, inventário) — virão depois.
- APK nativo do coletor: a Etapa 1 entrega o **webapp responsivo/PWA** no coletor; o APK é tarefa separada logo em seguida.
- Integração com NF-e de saída da Nadel (emissão da NF no portal da Nadel continua fora; o WMS apenas registra que a NF foi gerada no ML e libera a etapa).
- Saldo reservado independente (a API Bling documenta saldo físico e virtual, não campo `reservado` separado).

---

## 3. Fluxo Full no WMS (wizard)

O WMS automatiza as 16 etapas do fluxograma (S4-F1), agrupadas em telas do wizard:

| Etapa no fluxograma | O que o WMS faz |
|---------------------|-----------------|
| 01 Agendar data / definir itens | Usuário seleciona/importa a remessa Full no WMS. |
| 02 Imprimir lista de separação | O WMS mostra a lista de separação da remessa (não mais fora do WMS). |
| 03 Cruzar lista com endereços de estoque | **Automatizado:** WMS resolve SKU → bin via catálogo Bling local (substitui o ChatGPT). |
| 04 Separar etiquetas do produto por bin | Coletor mostra foto do produto + bin; aponta item a item. |
| 05 Separar produtos nos bins com etiquetas | Coletor confere cada item (verde/vermelho). |
| 06 Definir quantas caixas master/volumes | WMS sugere volumes com base nos itens e prazos do CD. |
| 07 Gerar/imprimir etiquetas dos volumes no ML | WMS baixa do ML as etiquetas de volume e mostra preview + botão imprimir. |
| 08 Conferir separado × lista e registrar quantidades | Confirmação no WMS; só libera emissão de NF se bater. |
| 09 Emitir NF pelo painel ML | WMS registra a NF do ML; não entra no portal. |
| 10 Levar bins para mesa de pré-embalagem | Status da remessa avança no WMS. |
| 11 Colocar catálogo / retirar adesivos de fornecedores | Checklist no coletor (controle obrigatório: nunca usar caixa de fornecedor na embalagem individual nem na caixa master). |
| 12 Colar adesivo de 5% de desconto | Checklist no coletor. |
| 13 Colar etiqueta Full sobre o código de barras NADEL | Coletor confirma a colagem. |
| 14 Acondicionar em caixas master com etiquetas de fornecedores | Checklist no coletor. |
| 15 Etiquetar caixas master e deixar separadas com NF e data para coleta | WMS imprime etiqueta master + data de coleta. |
| 16 Financeiro lança o estoque com base na NF gerada pelo Full | WMS registra o lançamento e avisa o financeiro (Jéssica). |

**Controles obrigatórios (do fluxograma):**
- Conferência da lista antes de emitir nota (etapa 08) — o WMS bloqueia a transição se as quantidades não baterem.
- Nunca utilizar caixas de fornecedor na embalagem individual nem na caixa master.
- Etiqueta de código de barras Full deve cobrir o código de barras NADEL.
- Após o Full estar OK, entregar a NF para o financeiro lançar o estoque — etapa obrigatória.

---

## 4. Modelos de produto (diferenciação no WMS)

| Tipo | Como o coletor trata |
|------|----------------------|
| **Unidade simples** | Pega o item na bin, confirma quantidade, avança. |
| **Kit / composição** | O coletor "apita" a caixa KIT 1, mostra os itens do grupo um por um, checkbox verde se confere, vermelho se errar a etiqueta. Só avança quando todos os componentes do kit estiverem coletados. |
| **Mangueira por metros** | Não há quantidade puxável do sistema; o usuário informa os metros necessários (campo livre "como e por quê") e confirma. |

---

## 5. Arquitetura (reaproveita o padrão APMAIL)

Monorepo pnpm, alinhado ao APMAIL da APTech:

- **Web:** React 19 + Vite + TanStack Router/Query + Tailwind 4 + shadcn/ui New York. Responsivo (mobile < 640 px, tablet 640–1023 px, desktop ≥ 1024 px). PWA para coletor Android. Mesma identidade visual do APMAIL (azul noite `#0D2B5E`, azul petróleo `#137A98`, ciano `#00C2CB`, fontes Inter + JetBrains Mono, StatusBadge por variante).
- **API:** Fastify + TypeScript + Kysely. Autenticação por sessão, contexto de requisição, autorização por tenant/perfil, Socket.IO para tempo real, filas BullMQ via Redis.
- **Worker:** Node + BullMQ. Filas: `wms-sync-bling`, `wms-sync-ml`, `wms-webhook-bling`, `wms-webhook-ml`, `wms-imprimir-etiquetas`.
- **Banco:** PostgreSQL 17 + migrations versionadas com checksum (imutáveis).
- **Credenciais:** AES-256-GCM para tokens OAuth do Bling/ML e segredos de webhook.
- **Auditoria:** tabela de auditoria (ação, entidade, metadados sem segredos, IP, requestId).
- **Deploy:** Docker Compose (Postgres, Redis, migrate, api, worker, web/nginx), pronto para Dokploy.

### 5.1 Serviços do Docker Compose

```
postgres  → PostgreSQL 17 (volume pgdata)
redis     → Redis 7 (volume redisdata)
migrate   → job one-shot que aplica migrations antes da API subir
api       → Fastify (porta 3001 interna), expõe REST + webhooks + Socket.IO
worker    → BullMQ worker (jobs assíncronos)
web       → nginx + build estático do React (porta 80), proxy para api
```

### 5.2 Variáveis de ambiente (exemplo)

```
NODE_ENV=development
APP_URL=http://localhost:8080
TZ=America/Sao_Paulo
LOG_LEVEL=info
DATABASE_URL=postgres://wms:wms@localhost:5432/wms
REDIS_URL=redis://localhost:6379/0
SESSION_SECRET=<base64 32 bytes>
CREDENTIALS_ENCRYPTION_KEY=<base64 32 bytes>
BLING_CLIENT_ID=...
BLING_CLIENT_SECRET=...
ML_CLIENT_ID=...
ML_CLIENT_SECRET=...
WEBHOOK_BASE_URL=https://seu-dominio/webhooks
API_PORT=3001
STORAGE_DIR=./.data/storage
```

---

## 6. Banco de dados (migrations iniciais)

Tabelas propostas (nomes a confirmar na implementação):

| Tabela | Finalidade |
|--------|------------|
| `empresas` | Empresa Nadel (tenant). |
| `usuarios` | Usuários do WMS (produção, expedição, financeiro, admin). |
| `produtos` | Catálogo espelhado do Bling: `id_bling`, `codigo`/SKU, `nome`, `tipo`, `situacao`, `formato` (S/V/E), `preco`, `unidade`, `gtin`/EAN, `imagem_url`, `categoria_id`, `ncm`, `estoque_minimo`, `estoque_maximo`, `localizacao_wms` (bin do WMS, pode haver +1), `saldo_fisico`, `saldo_virtual`, `atualizado_em`. |
| `produto_composicoes` | Estrutura de kits: `produto_pai_id`, `componente_id`, `quantidade`, `tipo_estoque`, `lancamento_estoque`. |
| `mlb_sku_map` | Vínculo MLB do Mercado Livre ↔ SKU do Bling: `mlb_id` (string), `sku` (codigo do Bling), `produto_id`, `tipo_integracao`, `atualizado_em`. |
| `remessas_full` | Remessa/envio inbound do ML: `id_remessa_ml`, `status`, `data_criacao`, `data_agendamento_cd`, `destino_cd`, `itens_confirmados`, `etiquetas_baixadas_em`, `nf_numero`, `nf_data`, `status_wms` (rascunho, separando, conferido, nf_emitida, enviado, concluido). |
| `remessa_itens` | Itens da remessa: `remessa_id`, `inventory_id`, `sku`, `mlb_id`, `titulo`, `ean`, `qtd_solicitada`, `qtd_confirmada`, `qtd_coletada`, `bin`, `status_item`. |
| `remessa_volumes` | Volumes/caixas master: `remessa_id`, `numero_volume`, `etiqueta_url`, `etiqueta_tipo` (PDF/ZPL), `impresso_em`. |
| `integracao_bling` | Tokens OAuth do Bling (criptografados), escopos, empresa. |
| `integracao_ml` | Tokens OAuth do ML (criptografados), usuário/seller, escopos, empresa. |
| `config_webhook` | URLs e segredos dos webhooks Bling/ML por empresa. |
| `webhook_events` | Eventos recebidos (eventId, recurso, ação, payload, processado_em, tentativas). |
| `auditoria` | Log de ações no WMS. |
| `schema_migrations` | Controle de migrations (Kysely padrão). |

**Localização forte:** `produtos.localizacao_wms` permite armazenar múltiplas localizações por produto (o WMS é a fonte da verdade; o Bling é apenas referência de leitura inicial).

---

## 7. Integração Bling (confirmada via OpenAPI)

Base: `https://api.bling.com.br/Api/v3`. Autenticação OAuth 2.0. Escopo de produtos/estoque definido no cadastro do aplicativo (403 se escopo insuficiente — não inventar nomes de escopo).

### 7.1 Endpoints usados

| Recurso | Rota | Método | Uso no WMS |
|---------|------|--------|------------|
| Produtos | `/produtos` | GET | Listar produtos com paginação (`pagina`, `limite`, `criterio`, `nome`, `criterio=5` todos). Filtro por `codigo` (SKU) para correlação. |
| Produto por ID | `/produtos/{idProduto}` | GET | Detalhe: `nome`, `codigo`, `preco`, `tipo`, `situacao`, `formato`, `unidade`, `gtin`, `imagemURL`, `categoria.id`, `tributacao.ncm`, `estoque.localizacao`. |
| Estrutura/kits | `/produtos/estruturas/{idProdutoEstrutura}` | GET | Componentes de um produto com composição (`formato=E`): `tipoEstoque`, `lancamentoEstoque`, `componentes[].produto.id`, `componentes[].quantidade`. |
| Adicionar componentes | `/produtos/estruturas/{id}/componentes` | POST | Manter composição no WMS (opcional, espelho). |
| Estoque/saldos | `/estoques/saldos` | GET | `idsProdutos[]` (obrigatório, máx 100), `codigos[]`, `filtroSaldoEstoque`. Retorna `saldoFisicoTotal`, `saldoVirtualTotal`, `depositos[].id/saldoFisico/saldoVirtual`. |
| Saldo por depósito | `/estoques/saldos/{idDeposito}` | GET | Saldo filtrado por depósito. |
| Lançamento de estoque | `/estoques` | POST | `operacao` (B/E/S), `quantidade`, `produto.id`, `deposito.id`. Para dar entrada/baixa no Bling quando o WMS confirma. |
| Depósitos | `/depositos` | GET | Listar depósitos (id, descricao, situacao, padrao). |
| Anúncios (MLB) | `/anuncios` | GET | Obrigatório `tipoIntegracao` (ex. `MercadoLivre`) e `idLoja`. Retorna `id`, `titulo`, `situacao`, `anuncioLoja.id` (ex. MLB...), `preco`. Usado para mapear MLB → produto. |
| Anúncio por ID | `/anuncios/{idAnuncio}` | GET | Detalhe com `produto.id` (para correlacionar MLB → SKU do Bling via produto). |
| Produto-loja | `/produtos/lojas` | GET | Vínculo produto ↔ loja (`codigo` = código do produto na loja). |

### 7.2 Webhook Bling (confirmado via docs)

- Cadastro: painel do aplicativo Bling → aba Webhooks → servidores, recursos, ações, versão do payload. Não há rota REST de subscribe/unsubscribe confirmada.
- Recursos relevantes: `product` (created/updated/deleted), `stock` (created/updated/deleted), `virtual_stock` (updated).
- Evento: `event` = `$resource.$action` (ex. `product.updated`, `stock.updated`).
- Assinatura: header `X-Bling-Signature-256` = HMAC hex SHA-256 do payload bruto com o client secret, prefixo `sha256=`, UTF-8. Validar em tempo constante.
- Responder HTTP 2xx em ≤ 5s; retentativas até 3 dias; tratar idempotência por `eventId`; eventos não ordenados.
- Payload estoque: `produto.id`, `deposito.id`, `deposito.saldoFisico`, `deposito.saldoVirtual`, `operacao` (E/S...), `quantidade`, totais.
- O webhook de estoque virtual é ativado automaticamente com o de estoque.

**Tratamento no WMS:** fila `wms-webhook-bling` → validar assinatura → gravar evento (idempotência por eventId) → job de atualização do produto/estoque local → notificar Socket.IO se houver tela aberta.

---

## 8. Integração Mercado Livre (a confirmar rotas exatas)

Base: `https://api.mercadolibre.com`. Autenticação OAuth 2.0.

### 8.1 Rotas candidatas (a validar em produção/homologação)

| Recurso | Rota candidata | Método | Uso no WMS | Status |
|---------|----------------|--------|------------|--------|
| Operações de remessa/inbound | `/stock/fulfillment/operations/inbound` (ou `/stock/fulfillment/operations`) | GET | Listar/consultar remessas Full do vendedor | a confirmar |
| Detalhe da remessa | `/stock/fulfillment/operations/{operation_id}` | GET | status, itens, volumes, prazos CD | a confirmar |
| Itens/estoque do seller | `/user-products` ou `/stock/fulfillment/items` | GET | `inventory_id`, `seller_sku`, `location_id`, `available_quantity` | a confirmar |
| Mapear SKU → MLB item | `/users/{user_id}/items` ou `/items` | GET | `id` (MLB), `seller_sku`, `variations`, `status` | a confirmar |
| Etiquetas de remessa/volume | `/stock/fulfillment/operations/{id}/labels` (ou `print_labels`) | GET | Baixar PDF/ZPL das etiquetas | a confirmar |
| Atualizar estoque local | `/stock/fulfillment/stock` ou `/inventories/{id}` | PUT | Quantidade local do seller | a confirmar |

### 8.2 Webhook ML (a confirmar)

- Tópico candidato: `fbm_stock_operations` (ou equivalente de operações de estoque/inbound).
- Payload: `resource`, `topic`, `user_id`, `sent`, `attempts`, `received`, `id` do recurso.
- Fluxo: webhook → chamar GET do detalhe da remessa → montar picking list no WMS.
- Confirmar se webhook traz corpo do recurso ou só o id; se há webhook de alteração de estoque local do seller; se confirma recebimento no CD pela API (provavelmente não — operação manual no portal do ML).

**Não confirmado:** nomes exatos de rotas, escopos OAuth, campos exatos do payload. Validar com o usuário após acesso de teste às contas Bling e ML.

---

## 9. Páginas e telas

### 9.1 Painel (PC)

| Tela | Finalidade |
|------|------------|
| Dashboard Full | Lista de remessas: Pedido X — data — status — itens — progresso da separação — ações (iniciar, conferir, imprimir etiquetas). |
| Detalhe da remessa | Itens da remessa com SKU, MLB, título, EAN, qtd solicitada/confirmada/coletada, bin, status. Volumes e etiquetas. |
| Configurações de integrações | Cadastrar/editar webhooks Bling e ML (URL, segredo, escopo, ativo/inativo), testar conexão, histórico de eventos. |
| Produtos | Catálogo espelhado do Bling com busca por SKU, localização WMS, tipo (simples/kit/mangueira), estoque físico/virtual. |

### 9.2 Coletor (PWA/webapp responsivo)

| Tela | Finalidade |
|------|------------|
| Login / seleção de empresa | Entrar no WMS. |
| Início do Full | Selecionar remessa Full para separar. |
| Wizard de separação (passo a passo) | Mostrar item atual: foto, SKU, título, EAN, qtd, bin. Checkbox verde/vermelho. Para kits: lista de componentes um a um. Para mangueira: campo de metros livre. Botão "Voltar" (desfazer passo). |
| Confirmação de remessa | Conferir separado × lista; registrar quantidades; avançar para emissão de NF. |
| Impressão de etiquetas | Preview do modelo de etiqueta (PDF/ZPL) que o ML trouxe; botão imprimir. |

---

## 10. Segurança e confiabilidade

- Webhooks validados por HMAC (Bling) e assinatura ML (a confirmar formato).
- Tokens OAuth criptografados em repouso (AES-256-GCM), descriptografados só no worker/API quando necessário.
- Idempotência de webhooks por `eventId` (evitar processamento duplicado).
- Filas BullMQ com retry/backoff; jobs falhados vão para `failed` e podem ser reenfileirados.
- Resposta HTTP 2xx em ≤ 5s para webhooks (requisito Bling).
- Não armazenar senhas/tokens em auditoria ou logs.

---

## 11. Abordagens consideradas e decisão

**A) WMS completo desde o início (monorepo + coletor PWA)** — ESCOLHIDA.  
Construir tudo de uma vez: base do monorepo, sincronização Bling/ML, wizard de separação, etiquetas, painel, configurações. O coletor usa o webapp PWA na Etapa 1 (APK nativo fica para etapa seguinte).

**B) Spike focado (validar APIs primeiro, construir depois)** — descartado por ora. O usuário quer começar já e ir até o final; o risco de rota faltante é mitigado pelo design doc com itens "a confirmar" que serão validados com acesso de teste.

**C) Híbrido** — descartado; a abordagem A entrega valor mais cedo para a Etapa 1.

---

## 12. Pendentes / não confirmados (a validar com o usuário)

1. **Acesso de teste às contas Bling e ML** (client_id/client_secret, URLs de webhook, tokens) para validar rotas exatas e escopos OAuth.
2. **Rotas exatas do ML** de inbound fulfillment (o OpenAPI do ML não foi acessível via WebFetch; as rotas candidatas acima precisam ser confirmadas na documentação oficial ou em conta de teste).
3. **Escopos OAuth** do Bling (não publicados no OpenAPI; 403 indica escopo insuficiente).
4. **Se o webhook do ML traz corpo do recurso ou só o id** (afeta o encadeamento das GETs para montar a picking list).
5. **Se a API do ML permite confirmar recebimento no CD** (provavelmente não; operação manual no portal).
6. **Se há webhook específico de alteração de localização/bin** no Bling (não confirmado; tratar edição de `produto.estoque.localizacao` como `product.updated` se o Bling gerar o evento — causalidade não confirmada).
7. **URL base dos webhooks** (a ser configurada na tela de configurações e exposta ao público para Bling/ML chamarem).

---

## 13. Próximos passos (após aprovação deste design)

1. Escrever plano de implementação por tarefas (`docs/superpowers/plans/2026-11-27-wms-nadel-full-plano.md`).
2. Scaffold do monorepo (pnpm workspaces, apps web/api/worker, packages db/shared).
3. Docker Compose + migrations iniciais.
4. Tela de configurações de integrações (Bling/ML).
5. Sincronização Bling (produtos, kits, estoque, localizações).
6. Integração ML (remessa Full, itens, etiquetas).
7. Wizard de separação no coletor + painel PC.
8. Deploy no Dokploy (pelo usuário).

---

**O que está aprovado com este design:** abordagem A, escopo da Etapa 1, fluxo wizard, modelos de produto, arquitetura monorepo padrão APMAIL, tabelas iniciais, integrações Bling/ML (com itens a confirmar), telas e segurança.

**Não aprovado ainda:** detalhes de rotas ML não confirmadas, nomes exatos de escopos OAuth, datas de deploy, APK nativo.

Confirme se este design reflete o que você quer. Se houver ajustes (ex.: remover/acrescentar tela, mudar ordem do wizard, outra preferência de banco/fila), diga antes de eu escrever o plano e começar a implementar.
