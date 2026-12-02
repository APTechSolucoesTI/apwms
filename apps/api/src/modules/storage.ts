import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { Storage } from '@wms/db';
import { requireEmpresa, ApiError, notFound } from '../authz/context.js';
import type { Resources } from './resources.js';

export function registerStorage(app: FastifyInstance, r: Resources) {
  const storage = new Storage(r.env.STORAGE_DIR, r.db);

  app.get('/api/storage/*', async (req, reply) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const relativePath = (req.params as Record<string, string>)['*'] ?? '';
    if (!relativePath) throw new ApiError(400, 'invalid_path', 'Caminho de arquivo inválido.');

    const volume = await r.db.selectFrom('remessa_volumes')
      .innerJoin('remessas_full', 'remessas_full.id', 'remessa_volumes.remessa_id')
      .select('remessa_volumes.id')
      .where('remessas_full.empresa_id', '=', empresaId)
      .where('remessa_volumes.etiqueta_url', '=', await storage.url(relativePath))
      .limit(1)
      .executeTakeFirst();
    if (!volume) throw notFound();

    try {
      const stream = await storage.read(relativePath);
      await once(stream, 'open');
      reply.header('Cache-Control', 'private, no-store');
      // Etiquetas do ML são PDF ou ZPL; servimos como anexo para abrir/imprimir.
      if (relativePath.endsWith('.pdf')) reply.header('Content-Type', 'application/pdf');
      else if (relativePath.endsWith('.zpl')) reply.header('Content-Type', 'text/plain; charset=utf-8');
      return reply.send(stream);
    } catch {
      throw new ApiError(404, 'not_found', 'Arquivo não encontrado.');
    }
  });
}
