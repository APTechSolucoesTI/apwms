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

- Importe o repositório como **Docker Compose** e selecione `./docker-compose.yml`.
- Configure `APP_URL` com a URL pública. Gere um `POSTGRES_PASSWORD` alfanumérico e duas chaves aleatórias de 32 bytes em base64 para `SESSION_SECRET` e `CREDENTIALS_ENCRYPTION_KEY`.
- Para criar a conta administrativa no banco inicial, configure `SEED_ADMIN_EMAIL` e uma senha única com pelo menos 16 caracteres em `SEED_ADMIN_SENHA`. O seed não redefine a senha de contas existentes em produção.
- O serviço `migrate` aplica as migrations, executa o seed quando configurado e precisa sair com código zero antes da API subir.
- Aponte o domínio para o serviço `web`, na porta 80. Valide `/healthz` e `/api/health`.
- Os valores de OAuth pertencem ao ambiente do Dokploy. A troca de códigos OAuth de Bling e Mercado Livre ainda está pendente no código.

## Etapas

- Etapa 1 (atual): processo Full completo — sync Bling, import ML, wizard de separação, etiquetas, painel, configurações de webhook.
- Próximas etapas: APK nativo do coletor, outros fluxos WMS (saída, recebimento, inventário).
