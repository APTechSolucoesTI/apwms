# WMS Nadel

WMS para automação do processo **Full** (separação e envio de estoque para o CD do Mercado Livre), da empresa Nadel.

## Stack

- Monorepo pnpm workspaces (`apps/*` + `packages/*`)
- Web: React 19 + Vite + TanStack Router/Query + Tailwind 4
- API: Fastify + TypeScript + Kysely + PostgreSQL 17 + Socket.IO
- Worker: Node + BullMQ + Redis 7
- Banco: PostgreSQL 17 com migrations versionadas (checksum)
- Deploy: Docker Compose pronto para Dokploy

## Estrutura

```
apps/
  web/       # Painel PC + coletor PWA (React/Tailwind)
  api/       # Fastify (REST + webhooks + Socket.IO)
  worker/    # BullMQ (sincronização, webhooks, separação, impressão)
packages/
  db/        # Kysely client, migrations, tipos, criptografia, storage
  shared/    # Schemas Zod, constants, events, permissions
docs/
  superpowers/
    specs/         # Design docs (brainstorming)
    plans/         # Planos de implementação
```

## Desenvolvimento

1. Copie `.env.example` para `.env` e preencha os segredos (`SESSION_SECRET`, `CREDENTIALS_ENCRYPTION_KEY`, `BLING_*`, `ML_*`).
2. Instale dependências: `pnpm install` (requer pnpm 12).
3. Suba infra dev: `docker compose -f docker-compose.dev.yml up -d` (Postgres + Redis).
4. Rode as migrations: `pnpm db:migrate`.
5. Rode os serviços: `pnpm dev` (API na 3001, web na 5173, worker).

## Produção (Dokploy)

- Use `docker compose up -d --build` com as variáveis de `.env` preenchidas.
- O serviço `migrate` aplica as migrations antes da API subir.
- O usuário cuida do commit, push e deploy no Dokploy.

## Etapas

- Etapa 1 (atual): processo Full completo — sync Bling, import ML, wizard de separação, etiquetas, painel, configurações de webhook.
- Próximas etapas: APK nativo do coletor, outros fluxos WMS (saída, recebimento, inventário).
