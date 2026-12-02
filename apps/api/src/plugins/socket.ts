import type { FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import { socketRedisKey } from '@wms/shared';
import { z } from 'zod';
import type { RequestContext } from '../authz/context.js';
import { contextForSessionHash, contextForToken, sessionRoom } from './auth.js';
import type { Resources } from '../modules/resources.js';

/**
 * Socket.IO com autenticação por cookie de sessão.
 * Salas: "empresa:<id>" (painel) e "remessa:<id>" (coletor acompanhando um pedido).
 */
export function installSocket(app: FastifyInstance, r: Resources): Server {
  // O adapter de Redis permite que API e worker emitam para os mesmos sockets.
  // O prefixo do canal precisa ser o mesmo dos dois lados (socketRedisKey).
  const pubClient = new Redis(r.env.REDIS_URL, { maxRetriesPerRequest: null });
  const subClient = pubClient.duplicate();
  const io = new Server(app.server, {
    cors: { origin: new URL(r.env.APP_URL).origin, credentials: true },
    adapter: createAdapter(pubClient, subClient, { key: socketRedisKey(r.env.REDIS_URL) }),
  });

  io.use(async (socket, next) => {
    try {
      const cookie = socket.handshake.headers.cookie ?? '';
      const match = /(?:^|;\s*)wms_session=([^;]+)/.exec(cookie);
      if (!match?.[1]) return next(new Error('unauthenticated'));
      const ctx = await contextForToken(r.db, decodeURIComponent(match[1]), socket.handshake.address, socket.id);
      if (!ctx?.empresaId) return next(new Error('unauthenticated'));
      socket.data.ctx = ctx;
      next();
    } catch {
      next(new Error('unauthenticated'));
    }
  });

  io.on('connection', (socket) => {
    const ctx = socket.data.ctx as RequestContext | undefined;
    if (!ctx?.empresaId) {
      socket.disconnect(true);
      return;
    }
    const { empresaId, userId, sessionHash, ip, requestId } = ctx;
    socket.join(`empresa:${empresaId}`);
    socket.join(`usuario:${userId}`);
    socket.join(sessionRoom(sessionHash));

    async function sessaoVigente() {
      if (!socket.connected) return false;
      const atual = await contextForSessionHash(r.db, sessionHash, ip, requestId).catch(() => null);
      if (!atual || atual.empresaId !== empresaId) socket.disconnect(true);
      return socket.connected;
    }

    // Sessões longas também recebem eventos sem enviar mensagens ao servidor.
    const timer = setInterval(() => void sessaoVigente(), 60_000).unref();
    socket.once('disconnect', () => clearInterval(timer));

    socket.on('remessa:entrar', async (remessaId: unknown) => {
      const parsed = z.uuid().safeParse(remessaId);
      if (!parsed.success || !(await sessaoVigente())) return;
      try {
        const remessa = await r.db.selectFrom('remessas_full').select('id')
          .where('id', '=', parsed.data)
          .where('empresa_id', '=', empresaId)
          .executeTakeFirst();
        if (remessa && socket.connected) await socket.join(`remessa:${remessa.id}`);
      } catch (error) {
        app.log.warn({ err: error, socketId: socket.id }, 'Falha ao autorizar sala de remessa');
      }
    });
    socket.on('remessa:sair', (remessaId: unknown) => {
      const parsed = z.uuid().safeParse(remessaId);
      if (parsed.success) socket.leave(`remessa:${parsed.data.toLowerCase()}`);
    });
  });

  return io;
}
