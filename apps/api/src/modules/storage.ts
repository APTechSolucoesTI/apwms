import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { Storage } from '@wms/db';
import { requireEmpresa, ApiError, notFound } from '../authz/context.js';
import type { Resources } from './resources.js';

const MIME_FOTOS = {
  jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
} as const;

export function registerStorage(app: FastifyInstance, r: Resources) {
  const storage = new Storage(r.env.STORAGE_DIR, r.db);

  app.get('/api/storage/*', async (req, reply) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const relativePath = (req.params as Record<string, string>)['*'] ?? '';
    if (!relativePath) throw new ApiError(400, 'invalid_path', 'Caminho de arquivo inválido.');
    const url = await storage.url(relativePath);
    const foto = /^produtos\/([\da-f-]{36})\/([\da-f-]{36})\/[\da-f]{64}\.(jpg|png|gif|webp|avif)$/.exec(relativePath);

    if (foto) {
      if (foto[1] !== empresaId) throw notFound();
      const produto = await r.db.selectFrom('produtos as p').select('p.id')
        .where('p.id', '=', foto[2]!).where('p.empresa_id', '=', empresaId)
        .where((eb) => eb.or([
          eb('p.imagem_url', '=', url),
          eb.exists(eb.selectFrom('produto_imagens as i').select('i.id')
            .whereRef('i.produto_id', '=', 'p.id').whereRef('i.empresa_id', '=', 'p.empresa_id')
            .where('i.url_armazenada', '=', url)),
        ])).executeTakeFirst();
      if (!produto) throw notFound();
    } else {
      const volume = await r.db.selectFrom('remessa_volumes')
      .innerJoin('remessas_full', 'remessas_full.id', 'remessa_volumes.remessa_id')
      .select('remessa_volumes.id')
      .where('remessas_full.empresa_id', '=', empresaId)
      .where('remessa_volumes.etiqueta_url', '=', url)
      .limit(1)
      .executeTakeFirst();
      if (!volume) throw notFound();
    }

    try {
      const stream = await storage.read(relativePath);
      await once(stream, 'open');
      reply.header('Cache-Control', 'private, no-store');
      if (foto) return reply.type(MIME_FOTOS[foto[3] as keyof typeof MIME_FOTOS]).send(stream);
      // Etiquetas do ML são PDF ou ZPL; servimos como anexo para abrir/imprimir.
      if (relativePath.endsWith('.pdf')) reply.header('Content-Type', 'application/pdf');
      else if (relativePath.endsWith('.zpl')) reply.header('Content-Type', 'text/plain; charset=utf-8');
      return reply.send(stream);
    } catch {
      throw new ApiError(404, 'not_found', 'Arquivo não encontrado.');
    }
  });
}
