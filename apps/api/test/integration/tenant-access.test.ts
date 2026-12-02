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
import { ApiError } from '../../src/authz/context.js';
import { registerAuth } from '../../src/modules/auth.js';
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

    for (const file of ['0001_base.sql', '0002_wms_full.sql']) {
      const url = new URL('../../../../packages/db/migrations/' + file, import.meta.url);
      await sql.raw(await readFile(url, 'utf8')).execute(db);
    }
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
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code });
      return reply.send(error);
    });
    io = installSocket(app, resources);
    resources.io = io;
    registerAuth(app, resources);
    registerStorage(app, resources);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  beforeEach(async () => {
    io.disconnectSockets(true);
    await db.deleteFrom('sessoes').execute();
    await db.deleteFrom('empresa_usuarios').execute();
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
