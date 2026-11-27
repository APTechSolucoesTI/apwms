import type { FastifyInstance } from 'fastify';
import { Storage } from '@wms/db';
import { requireEmpresa, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';

const TIPOS = new Set(['application/pdf', 'application/octet-stream', 'text/plain', 'image/png', 'image/jpeg']);

export function registerStorage(app: FastifyInstance, r: Resources) {
  const storage = new Storage(r.env.STORAGE_DIR, r.db);

  app.get('/api/storage/*', async (req, reply) => {
    requireEmpresa(req.ctx);
    const relativePath = (req.params as Record<string, string>)['*'] ?? '';
    if (!relativePath) throw new ApiError(400, 'invalid_path', 'Caminho de arquivo inválido.');
    try {
      const stream = await storage.read(relativePath);
      reply.header('Cache-Control', 'private, max-age=60');
      return reply.send(stream);
    } catch {
      throw new ApiError(404, 'not_found', 'Arquivo não encontrado.');
    }
  });
}
