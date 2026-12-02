import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type RequestContext } from '../src/authz/context.js';
import { registerMl } from '../src/modules/ml.js';
import type { Resources } from '../src/modules/resources.js';

const empresaId = '00000000-0000-4000-8000-000000000001';
const remessaId = '00000000-0000-4000-8000-000000000002';
const contaId = '00000000-0000-4000-8000-000000000003';

function arrange(papel = 'admin') {
  const app = Fastify();
  const context: RequestContext = {
    empresaId, userId: 'usuario', papel, requestId: 'requisicao', ip: '127.0.0.1', sessionHash: 'sessao',
  };
  app.addHook('preHandler', async (req) => { req.ctx = context; });
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code });
    return reply.code(500).send();
  });
  const conexao = { id: contaId, nome: 'Nadel', client_id: 'app', encrypted_access_token: 'cifrado' };
  const selectFrom = vi.fn((table: string) => ({
    select: vi.fn().mockReturnThis(),
    selectAll: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue([conexao]),
    executeTakeFirst: vi.fn().mockResolvedValue(
      table === 'remessas_full' ? { id: remessaId } : table === 'integracao_ml' ? conexao : undefined,
    ),
  }));
  const insertInto = vi.fn((_table: string) => ({
    values: vi.fn().mockReturnThis(),
    returning: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue([]),
    executeTakeFirst: vi.fn().mockResolvedValue({ id: remessaId }),
  }));
  const updateTable = vi.fn(() => ({
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    returning: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ id: contaId }),
  }));
  const queue = { add: vi.fn().mockResolvedValue({ id: 'job' }) };
  const transaction = vi.fn(() => ({ execute: (run: (db: unknown) => unknown) => run(resources.db) }));
  const pendentes = new Map<string, string>();
  const set = vi.fn(async (key: string, value: string, _mode: string, _seconds: number) => { pendentes.set(key, value); });
  const getdel = vi.fn(async (key: string) => {
    const value = pendentes.get(key);
    pendentes.delete(key);
    return value;
  });
  const resources = {
    db: { selectFrom, insertInto, transaction, updateTable },
    queues: { 'wms-sync-ml': queue, 'wms-imprimir-etiquetas': queue },
    redis: { set, getdel },
    env: {
      APP_URL: 'https://wms.example.test',
      CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    },
  } as unknown as Resources;
  registerMl(app, resources);
  return { app, context, queue, insertInto, transaction, set };
}

describe('proteções das remessas Full', () => {
  let app: ReturnType<typeof Fastify> | undefined;
  afterEach(async () => {
    await app?.close();
    vi.unstubAllGlobals();
  });

  it('devolve a conta conectada sem a credencial cifrada', async () => {
    ({ app } = arrange());
    const response = await app.inject({ url: '/api/integrations/ml' });
    expect(response.statusCode).toBe(200);
    expect(response.json().conexoes[0].conectado).toBe(true);
    expect(response.body).not.toContain('cifrado');
    expect(response.body).not.toContain('encrypted_access_token');
  });

  it('recusa o disparo legado de importação sem enfileirar ou gravar dados', async () => {
    const setup = arrange();
    app = setup.app;
    const response = await app.inject({ method: 'POST', url: '/api/remessas-full/importar' });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ code: 'planejamento_full_indisponivel' });
    expect(setup.queue.add).not.toHaveBeenCalled();
    expect(setup.insertInto).not.toHaveBeenCalled();
  });

  it('mantém a operação legada restrita ao administrador', async () => {
    const setup = arrange('operador');
    app = setup.app;
    const response = await app.inject({ method: 'POST', url: '/api/remessas-full/importar' });
    expect(response.statusCode).toBe(403);
    expect(setup.transaction).not.toHaveBeenCalled();
  });

  it('recusa a descarga automática de etiqueta de uma remessa existente', async () => {
    const setup = arrange();
    app = setup.app;
    const response = await app.inject({
      method: 'POST', url: '/api/remessas-full/' + remessaId + '/baixar-etiquetas',
    });
    expect(response.statusCode).toBe(422);
    expect(setup.queue.add).not.toHaveBeenCalled();
  });

  it('vincula o state à sessão, aceita um único callback e não importa automaticamente', async () => {
    const setup = arrange();
    app = setup.app;
    const fetch = vi.fn().mockResolvedValue(Response.json({
      access_token: 'token-de-teste', refresh_token: 'refresh-de-teste', user_id: 123,
    }));
    vi.stubGlobal('fetch', fetch);
    const inicio = await app.inject({
      method: 'POST',
      url: '/api/integrations/ml/connect',
      payload: { client_id: 'app', client_secret: 'segredo-de-teste', nome: 'Nadel' },
    });
    expect(inicio.statusCode).toBe(200);
    const url = new URL(inicio.json().authorizeUrl);
    const state = url.searchParams.get('state');
    expect(state).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(setup.set).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'EX', 600);
    expect(setup.set.mock.calls[0]?.[1]).not.toContain('segredo-de-teste');
    const callback = '/api/integrations/ml/callback?code=codigo-de-teste&state=' + state;

    setup.context.sessionHash = 'outra-sessao';
    expect((await app.inject(callback)).statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();

    setup.context.sessionHash = 'sessao';
    const autorizada = await app.inject(callback);
    expect(autorizada.statusCode).toBe(303);
    expect(autorizada.headers.location).toBe('/settings/integracao');
    expect(fetch).toHaveBeenCalledOnce();
    expect(setup.queue.add).not.toHaveBeenCalled();

    expect((await app.inject(callback)).statusCode).toBe(400);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
