import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import cookie from '@fastify/cookie';
import type { RedisAdapter } from '@socket.io/redis-adapter';
import { createDb, hashPassword, sql, Storage } from '@wms/db';
import Fastify from 'fastify';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, verificarEmpresaDaPagina } from '../../src/authz/context.js';
import { registerAuth } from '../../src/modules/auth.js';
import { registerEmpresas } from '../../src/modules/empresas.js';
import type { Resources } from '../../src/modules/resources.js';
import { registerStorage } from '../../src/modules/storage.js';
import { contextForToken, createSession } from '../../src/plugins/auth.js';
import { installSocket } from '../../src/plugins/socket.js';

const databaseUrl = process.env.WMS_TENANT_TEST_DATABASE_URL;
const redisUrl = process.env.WMS_TENANT_TEST_REDIS_URL;
const schema = 'tenant_' + randomUUID().replaceAll('-', '');
const empresaId = randomUUID();
const outraEmpresaId = randomUUID();
const usuarioId = randomUUID();
const remessaId = randomUUID();
const outraRemessaId = randomUUID();
const cncLegada = randomUUID();
const adminLegado = randomUUID();
const remessaLegada = randomUUID();
const arquivo = 'etiquetas/001/1234.pdf';
const outroArquivo = 'etiquetas/002/5678.zpl';
const orfao = 'etiquetas/001/1235.pdf';
const email = 'operador@example.test';
const senha = 'senha-sintetica-local';

describe.skipIf(!databaseUrl || !redisUrl)('isolamento operacional entre empresas', () => {
  let db: Resources['db'];
  let adminDb: Resources['db'];
  let io: Resources['io'];
  let origin: string;
  let root: string;
  let token: string;
  const app = Fastify();

  beforeAll(async () => {
    const isolated = new URL(databaseUrl!);
    if (![isolated.hostname, new URL(redisUrl!).hostname].every((host) => host === '127.0.0.1')) {
      throw new Error('Use PostgreSQL e Redis locais dedicados ao teste.');
    }
    adminDb = createDb(isolated.toString());
    await sql`create schema ${sql.id(schema)}`.execute(adminDb);
    isolated.searchParams.set('options', '-csearch_path=' + schema);
    db = createDb(isolated.toString());

    for (const file of [
      '0001_base.sql', '0002_wms_full.sql', '0003_sync_log.sql', '0004_bling_client_secret.sql',
      '0005_id_bling_bigint.sql', '0006_multi_conexao_bling.sql', '0007_sync_log_integracao.sql',
      '0008_renomear_conexao_nadel_cnc.sql', '0009_vincular_produtos_conexao.sql',
      '0010_webhook_por_conexao.sql', '0011_estoque_localizacoes_movimentos.sql',
      '0012_escopo_vinculos_mlb.sql', '0013_referencia_localizacao_bling.sql',
      '0014_retomada_catalogo_bling.sql', '0015_estoque_fisico_bins.sql',
      '0016_saldo_fisico_confirmado.sql', '0017_indice_catalogo_vinculado.sql',
      '0018_armazenamento_fotos.sql', '0019_fidelidade_catalogo_bling.sql',
      '0020_entrega_webhooks_bling.sql',
    ]) {
      const url = new URL('../../../../packages/db/migrations/' + file, import.meta.url);
      await sql.raw(await readFile(url, 'utf8')).execute(db);
    }
    await db.insertInto('empresas').values({ id: cncLegada, nome: 'Nadel', slug: 'nadel' }).execute();
    await db.insertInto('usuarios').values({ id: adminLegado, nome: 'Admin legado', email: 'admin-legado@example.test', senha_hash: await hashPassword(senha) }).execute();
    await db.insertInto('empresa_usuarios').values({ empresa_id: cncLegada, usuario_id: adminLegado, papel: 'admin' }).execute();
    await db.insertInto('remessas_full').values({ id: remessaLegada, empresa_id: cncLegada, id_remessa_ml: 'FUL-LEGADO' }).execute();
    await sql.raw(await readFile(new URL('../../../../packages/db/migrations/0021_tenants_operacionais.sql', import.meta.url), 'utf8')).execute(db);
    root = await mkdtemp(join(tmpdir(), 'wms-tenant-'));
    const storage = new Storage(root);
    await storage.write(arquivo, Readable.from('etiqueta própria'));
    await storage.write(outroArquivo, Readable.from('etiqueta da outra empresa'));
    await storage.write(orfao, Readable.from('arquivo não cadastrado'));

    await db.insertInto('empresas').values([
      { id: empresaId, nome: 'A', slug: 'empresa-a' },
      { id: outraEmpresaId, nome: 'B', slug: 'empresa-b' },
    ]).execute();
    await db.insertInto('usuarios').values({
      id: usuarioId, nome: 'Operador', email, senha_hash: await hashPassword(senha), papel: 'admin',
    }).execute();
    await db.insertInto('remessas_full').values([
      { id: remessaId, empresa_id: empresaId, id_remessa_ml: 'FUL-001' },
      { id: outraRemessaId, empresa_id: outraEmpresaId, id_remessa_ml: 'FUL-002' },
    ]).execute();
    await db.insertInto('remessa_volumes').values([
      { remessa_id: remessaId, numero_volume: '1', etiqueta_url: await storage.url(arquivo) },
      { remessa_id: outraRemessaId, numero_volume: '2', etiqueta_url: await storage.url(outroArquivo) },
    ]).execute();

    const resources = { db, env: { APP_URL: 'http://127.0.0.1', REDIS_URL: redisUrl, STORAGE_DIR: root } } as Resources;
    await app.register(cookie);
    app.addHook('preHandler', async (req) => {
      const cookie = req.cookies.wms_session;
      req.ctx = cookie ? await contextForToken(db, cookie, req.ip, req.id) : null;
      verificarEmpresaDaPagina(req.ctx, req.headers['x-wms-empresa']);
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code });
      return reply.send(error);
    });
    io = installSocket(app, resources);
    resources.io = io;
    registerAuth(app, resources);
    registerEmpresas(app, resources);
    registerStorage(app, resources);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  beforeEach(async () => {
    io.disconnectSockets(true);
    await db.deleteFrom('sessoes').execute();
    await db.deleteFrom('empresa_usuarios').where('usuario_id', '=', usuarioId).execute();
    await db.updateTable('usuarios').set({ ativo: true }).where('id', '=', usuarioId).execute();
    await db.insertInto('empresa_usuarios').values({ empresa_id: empresaId, usuario_id: usuarioId, papel: 'operador' }).execute();
    token = await createSession(db, usuarioId, empresaId, 1);
  });

  afterAll(async () => {
    if (io) {
      const adapter = io.of('/').adapter as RedisAdapter;
      await io.close();
      (adapter.pubClient as Redis).disconnect();
      (adapter.subClient as Redis).disconnect();
    }
    await app.close();
    if (db) await db.destroy();
    if (adminDb) {
      await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(adminDb);
      await adminDb.destroy();
    }
    if (root && dirname(resolve(root)) === resolve(tmpdir()) && basename(root).startsWith('wms-tenant-')) {
      await rm(root, { recursive: true, force: true });
    }
  });

  function authenticatedRequest(url: string, method: 'GET' | 'POST' = 'GET') {
    return app.inject({ method, url, headers: { cookie: 'wms_session=' + token } });
  }

  async function connectSocket() {
    const url = new URL('/socket.io/?EIO=4&transport=polling', origin);
    const headers = { cookie: 'wms_session=' + token };
    const opening = await (await fetch(url, { headers })).text();
    url.searchParams.set('sid', (JSON.parse(opening.slice(1)) as { sid: string }).sid);
    const send = async (body: string) => {
      const response = await fetch(url, { method: 'POST', body, headers });
      expect(response.ok).toBe(true);
      await response.text();
    };
    await send('40');
    const connected = await (await fetch(url, { headers })).text();
    const socketId = (JSON.parse(connected.slice(2)) as { sid: string }).sid;
    const socket = io.sockets.sockets.get(socketId);
    if (!socket) throw new Error('Socket sintético não conectado.');
    return { socket, send };
  }

  it('devolve o papel da empresa no login e em /me', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, senha } });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ empresa_id: empresaId, papel: 'operador' });

    const me = await authenticatedRequest('/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ empresa_id: empresaId, papel: 'operador' });
  });

  it('preserva a empresa e a remessa legadas e cria as novas unidades sem dados operacionais', async () => {
    const cnc = await db.selectFrom('empresas').select(['id', 'nome']).where('slug', '=', 'nadel').executeTakeFirstOrThrow();
    expect(cnc).toEqual({ id: cncLegada, nome: 'Nadel CNC' });
    const empresas = await db.selectFrom('empresa_usuarios').innerJoin('empresas', 'empresas.id', 'empresa_usuarios.empresa_id')
      .select(['empresas.id', 'empresas.nome']).where('usuario_id', '=', adminLegado).orderBy('empresas.nome').execute();
    expect(empresas.map(({ nome }) => nome)).toEqual(['ND Pneumática', 'Nadel CNC', 'Nadel Ferramentas']);
    expect(await db.selectFrom('remessas_full').select(['id', 'empresa_id'])
      .where('empresa_id', 'in', empresas.map(({ id }) => id)).execute()).toEqual([{ id: remessaLegada, empresa_id: cncLegada }]);
    expect(await db.selectFrom('integracao_bling').select('id').where('empresa_id', 'in', empresas.map(({ id }) => id)).execute()).toEqual([]);
  });

  it('lista só empresas autorizadas e impede a troca para uma empresa de terceiros', async () => {
    const list = await authenticatedRequest('/api/auth/empresas');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([{ id: empresaId, nome: 'A', slug: 'empresa-a', logo_url: null, papel: 'operador' }]);
    const forbidden = await app.inject({ method: 'POST', url: '/api/auth/empresa', cookies: { wms_session: token }, payload: { empresaId: outraEmpresaId } });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.cookies).toHaveLength(0);
    expect((await authenticatedRequest('/api/auth/me')).json()).toMatchObject({ empresa_id: empresaId });
  });

  it('troca a sessão e o papel e bloqueia a mídia da empresa anterior', async () => {
    await db.insertInto('empresa_usuarios').values({ empresa_id: outraEmpresaId, usuario_id: usuarioId, papel: 'admin' }).execute();
    const { socket } = await connectSocket();
    const changed = await app.inject({ method: 'POST', url: '/api/auth/empresa', cookies: { wms_session: token }, payload: { empresaId: outraEmpresaId } });
    expect(changed.statusCode).toBe(200);
    const replacement = changed.cookies.find((item) => item.name === 'wms_session');
    expect(replacement?.value).toBeTruthy();
    expect((await authenticatedRequest('/api/auth/me')).statusCode).toBe(401);
    await vi.waitFor(() => expect(socket.connected).toBe(false));
    token = replacement!.value;
    expect((await authenticatedRequest('/api/auth/me')).json()).toMatchObject({ empresa_id: outraEmpresaId, papel: 'admin' });
    const abaAntiga = await app.inject({ url: '/api/auth/me', cookies: { wms_session: token }, headers: { 'x-wms-empresa': empresaId } });
    expect(abaAntiga.statusCode).toBe(409);
    expect(abaAntiga.json()).toEqual({ code: 'empresa_alterada' });
    expect((await authenticatedRequest('/api/storage/' + arquivo)).statusCode).toBe(404);
    expect((await authenticatedRequest('/api/storage/' + outroArquivo)).statusCode).toBe(200);
  });

  it('bloqueia administração e sessão de empresa inativa', async () => {
    expect((await authenticatedRequest('/api/empresas')).statusCode).toBe(403);
    await db.updateTable('empresas').set({ ativo: false }).where('id', '=', empresaId).execute();
    try {
      expect((await authenticatedRequest('/api/auth/me')).statusCode).toBe(401);
    } finally {
      await db.updateTable('empresas').set({ ativo: true }).where('id', '=', empresaId).execute();
    }
  });

  it('aceita referências externas iguais em empresas diferentes', async () => {
    await db.insertInto('remessas_full').values({ empresa_id: outraEmpresaId, id_remessa_ml: 'FUL-001' }).execute();
    try {
      expect(await db.selectFrom('remessas_full').select('id').where('id_remessa_ml', '=', 'FUL-001').execute()).toHaveLength(2);
    } finally {
      await db.deleteFrom('remessas_full').where('empresa_id', '=', outraEmpresaId).where('id_remessa_ml', '=', 'FUL-001').execute();
    }
  });

  it('limita a administração à empresa em que o usuário tem perfil administrativo', async () => {
    await db.updateTable('empresa_usuarios').set({ papel: 'admin' }).where('empresa_id', '=', empresaId).execute();
    await db.insertInto('empresa_usuarios').values({ empresa_id: outraEmpresaId, usuario_id: usuarioId, papel: 'financeiro' }).execute();
    const empresas = await authenticatedRequest('/api/empresas');
    expect(empresas.json().map((empresa: { id: string }) => empresa.id)).toEqual([empresaId]);
    expect((await authenticatedRequest(`/api/empresas/${outraEmpresaId}/usuarios`)).statusCode).toBe(404);
    const operacao = await app.inject({ method: 'PATCH', url: `/api/empresas/${outraEmpresaId}/usuarios/${usuarioId}`, cookies: { wms_session: token }, payload: { papel: 'admin' } });
    expect(operacao.statusCode).toBe(404);
  });

  it('revoga a sessão de um usuário desativado', async () => {
    await db.updateTable('usuarios').set({ ativo: false }).where('id', '=', usuarioId).execute();
    expect((await authenticatedRequest('/api/auth/me')).statusCode).toBe(401);
  });

  it('revoga a sessão ao remover o vínculo mesmo que exista vínculo com outra empresa', async () => {
    await db.deleteFrom('empresa_usuarios').where('empresa_id', '=', empresaId).execute();
    await db.insertInto('empresa_usuarios').values({ empresa_id: outraEmpresaId, usuario_id: usuarioId, papel: 'admin' }).execute();
    expect((await authenticatedRequest('/api/auth/me')).statusCode).toBe(401);
  });

  it('mantém o download autorizado pelas URLs históricas sem cache compartilhado entre sessões', async () => {
    const response = await authenticatedRequest('/api/storage/' + arquivo);
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('etiqueta própria');
    expect(response.headers['cache-control']).toContain('no-store');
  });

  it.each([outroArquivo, orfao])('nega arquivo sem vínculo com a empresa atual (%s)', async (path) => {
    expect((await authenticatedRequest('/api/storage/' + path)).statusCode).toBe(404);
  });

  it('autoriza a sala da própria empresa e rejeita outra remessa', async () => {
    const { socket, send } = await connectSocket();
    await send('42' + JSON.stringify(['remessa:entrar', outraRemessaId]));
    await send('42' + JSON.stringify(['remessa:entrar', remessaId]));

    await vi.waitFor(() => expect(socket.rooms.has('remessa:' + remessaId)).toBe(true));
    expect(socket.rooms.has('remessa:' + outraRemessaId)).toBe(false);
  });

  it('deixa de entregar atualizações à sessão encerrada por logout', async () => {
    const { socket } = await connectSocket();
    expect((await authenticatedRequest('/api/auth/logout', 'POST')).statusCode).toBe(200);
    await vi.waitFor(() => expect(socket.connected).toBe(false));
  });

  it('desconecta o socket se o vínculo foi revogado antes de entrar em uma sala', async () => {
    const { socket, send } = await connectSocket();
    await db.deleteFrom('empresa_usuarios').where('empresa_id', '=', empresaId).execute();
    await send('42' + JSON.stringify(['remessa:entrar', remessaId]));
    await vi.waitFor(() => expect(socket.connected).toBe(false));
  });
});
