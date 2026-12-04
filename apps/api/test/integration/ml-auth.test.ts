import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createDb, decryptSecret, encryptSecret, sql } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/authz/context.js';
import { registerMl } from '../../src/modules/ml.js';
import type { Resources } from '../../src/modules/resources.js';

const url = process.env.WMS_TENANT_TEST_DATABASE_URL;
const schema = `ml_auth_${randomUUID().replaceAll('-', '')}`;
const company = randomUUID();
const forbiddenCompany = randomUUID();
const integration = randomUUID();
const forbiddenIntegration = randomUUID();
const encryptionKey = Buffer.alloc(32, 95).toString('base64');
const cipher = (value: string) => encryptSecret(value, encryptionKey);

describe.skipIf(!url)('renovação OAuth do Mercado Livre', () => {
  const app = Fastify();
  let base: Resources['db'];
  let db: Resources['db'];

  beforeAll(async () => {
    const isolated = new URL(url!);
    if (isolated.hostname !== '127.0.0.1') throw new Error('Use PostgreSQL local dedicado ao teste.');
    base = createDb(isolated.toString());
    await sql`create schema ${sql.id(schema)}`.execute(base);
    isolated.searchParams.set('options', `-csearch_path=${schema}`);
    db = createDb(isolated.toString());
    const migrations = new URL('../../../../packages/db/migrations/', import.meta.url);
    for (const file of ['0001_base.sql', '0002_wms_full.sql', '0004_bling_client_secret.sql', '0010_webhook_por_conexao.sql']) {
      await sql.raw(await readFile(new URL(file, migrations), 'utf8')).execute(db);
    }
    await db.insertInto('empresas').values([
      { id: company, nome: 'A', slug: 'empresa-a' }, { id: forbiddenCompany, nome: 'B', slug: 'empresa-b' },
    ]).execute();
    await db.insertInto('integracao_ml').values([
      { id: integration, nome: 'Conta A', empresa_id: company, client_id: 'aplicativo-a', user_id: '123', encrypted_client_secret: cipher('segredo-teste') },
      { id: forbiddenIntegration, nome: 'Conta B', empresa_id: forbiddenCompany, client_id: 'aplicativo-b', user_id: '456', encrypted_client_secret: cipher('segredo-de-outra-conta') },
    ]).execute();
    app.addHook('preHandler', async (req) => { req.ctx = { empresaId: company, papel: 'admin', userId: 'teste', sessionHash: 'sessao', ip: req.ip, requestId: req.id }; });
    app.setErrorHandler((error, _req, reply) => error instanceof ApiError
      ? reply.code(error.statusCode).send({ code: error.code }) : reply.send(error));
    registerMl(app, { db, env: { CREDENTIALS_ENCRYPTION_KEY: encryptionKey } } as Resources);
  });

  beforeEach(async () => {
    await db.updateTable('integracao_ml').set({ encrypted_access_token: cipher('access-antigo'), encrypted_refresh_token: cipher('refresh-antigo'), escopos: ['read', 'offline_access'] })
      .where('id', '=', integration).execute();
  });

  afterEach(() => vi.unstubAllGlobals());

  afterAll(async () => {
    await app.close();
    if (db) await db.destroy();
    if (base) {
      await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(base);
      await base.destroy();
    }
  });

  function diagnose(integracaoId = integration) {
    return app.inject({ method: 'POST', url: '/api/integrations/ml/diagnostico', payload: { integracaoId } });
  }

  function mockProvider(onRefresh: () => Response | Promise<Response>, marketplace = 'MLB') {
    const send = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/oauth/token') {
        expect(init?.method).toBe('POST');
        expect(init?.body).toEqual(new URLSearchParams({ grant_type: 'refresh_token', client_id: 'aplicativo-a', client_secret: 'segredo-teste', refresh_token: 'refresh-antigo' }));
        return onRefresh();
      }
      if (path !== '/users/me') throw new Error(`Rota inesperada: ${path}`);
      const authorization = new Headers(init?.headers).get('authorization');
      if (authorization === 'Bearer access-antigo') return Response.json({}, { status: 401 });
      expect(authorization).toBe('Bearer access-novo');
      return Response.json({ id: 123, site_id: marketplace });
    });
    vi.stubGlobal('fetch', send);
    return send;
  }

  it('renova uma única vez para duas consultas concorrentes e grava a rotação cifrada', async () => {
    const refresh = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return Response.json({ access_token: 'access-novo', refresh_token: 'refresh-novo', user_id: 123, scope: 'read offline_access' });
    });
    mockProvider(refresh);
    const results = await Promise.all([diagnose(), diagnose()]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200]);
    for (const result of results) {
      expect(result.json()).toMatchObject({ access_token_valido: true, usuario_status: 200, site_id: 'MLB', acesso_leitura: true });
      expect(result.body).not.toMatch(/(?:access-novo|refresh-novo|segredo-teste)/);
    }
    expect(refresh).toHaveBeenCalledOnce();
    const row = await db.selectFrom('integracao_ml').select(['encrypted_access_token', 'encrypted_refresh_token']).where('id', '=', integration).executeTakeFirstOrThrow();
    expect(decryptSecret(row.encrypted_access_token!, encryptionKey)).toBe('access-novo');
    expect(decryptSecret(row.encrypted_refresh_token!, encryptionKey)).toBe('refresh-novo');
  });

  it('preserva os tokens e não repete a renovação quando o Mercado Livre limita a conta', async () => {
    const refresh = vi.fn(() => Response.json({ secret: 'texto externo' }, { status: 429 }));
    const send = mockProvider(refresh);
    const result = await diagnose();
    expect(result.json()).toMatchObject({ access_token_valido: false, usuario_status: 401, renovacao: 'temporariamente_indisponivel' });
    expect(result.body).not.toContain('texto externo');
    expect(send).toHaveBeenCalledTimes(2);
    const tokens = await db.selectFrom('integracao_ml').select(['encrypted_access_token', 'encrypted_refresh_token']).where('id', '=', integration).executeTakeFirstOrThrow();
    expect(decryptSecret(tokens.encrypted_access_token!, encryptionKey)).toBe('access-antigo');
    expect(decryptSecret(tokens.encrypted_refresh_token!, encryptionKey)).toBe('refresh-antigo');
  });

  it('não grava OAuth de outro vendedor e mantém a sessão anterior', async () => {
    const refresh = vi.fn(() => Response.json({ access_token: 'access-novo', refresh_token: 'refresh-novo', user_id: 456, scope: 'read' }));
    const send = mockProvider(refresh);
    expect((await diagnose()).json()).toMatchObject({ access_token_valido: false, renovacao: 'resposta_invalida' });
    expect(send).toHaveBeenCalledTimes(2);
    const row = await db.selectFrom('integracao_ml').select('encrypted_refresh_token').where('id', '=', integration).executeTakeFirstOrThrow();
    expect(decryptSecret(row.encrypted_refresh_token!, encryptionKey)).toBe('refresh-antigo');
  });

  it('não consulta uma conta de outra empresa', async () => {
    const send = mockProvider(() => Response.json({}));
    expect((await diagnose(forbiddenIntegration)).statusCode).toBe(404);
    expect(send).not.toHaveBeenCalled();
  });

  it('não considera válido um token para outro país', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 123, site_id: 'MLA' })));
    expect((await diagnose()).json()).toMatchObject({ access_token_valido: false, site_id: 'MLA' });
  });
});
