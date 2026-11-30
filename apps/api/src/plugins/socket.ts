import type { FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import { socketRedisKey } from '@wms/shared';
import { contextForToken } from '../plugins/auth.js';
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
    const ctx = socket.data.ctx as { empresaId: string; userId: string };
    if (!ctx?.empresaId) {
      socket.disconnect(true);
      return;
    }
    socket.join(`empresa:${ctx.empresaId}`);
    socket.join(`usuario:${ctx.userId}`);

    socket.on('remessa:entrar', (remessaId: unknown) => {
      if (typeof remessaId === 'string' && remessaId.length > 0) socket.join(`remessa:${remessaId}`);
    });
    socket.on('remessa:sair', (remessaId: unknown) => {
      if (typeof remessaId === 'string' && remessaId.length > 0) socket.leave(`remessa:${remessaId}`);
    });
  });

  return io;
}
