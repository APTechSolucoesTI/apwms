import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { WorkerContext } from '../context.js';
import { baixarImagemBling, ImagemBlingInvalida } from '../integrations/bling-image.js';

type FotoJob = { empresaId: string; integracaoId: string; produtoId: string };

export function criarJobFotosBling(ctx: Pick<WorkerContext, 'queues'>, data: FotoJob) {
  return ctx.queues['wms-cache-imagens-bling'].add('cache-fotos', data, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000, jitter: 0.5 },
    deduplication: { id: data.produtoId, keepLastIfActive: true },
  });
}

export async function handleCacheImagensBling(ctx: WorkerContext, job: { data: FotoJob }) {
  const { empresaId, integracaoId, produtoId } = job.data;
  const imagens = await ctx.db.selectFrom('produto_imagens').select(['id', 'url'])
    .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
    .where('produto_id', '=', produtoId).where('url_armazenada', 'is', null)
    .orderBy('principal', 'desc').orderBy('ordem').execute();
  let armazenadas = 0;
  let indisponiveis = 0;
  let falhaTemporaria = false;

  for (const imagem of imagens) {
    let arquivo;
    try {
      arquivo = await baixarImagemBling(imagem.url);
    } catch (error) {
      if (error instanceof ImagemBlingInvalida) indisponiveis++;
      else falhaTemporaria = true;
      continue;
    }

    const hash = createHash('sha256').update(arquivo.bytes).digest('hex');
    const relativo = ['produtos', empresaId, produtoId, hash + '.' + arquivo.extensao].join('/');
    if (!(await ctx.storage.exists(relativo))) {
      await ctx.storage.writeAtomic(relativo, Readable.from([arquivo.bytes]));
    }
    const url = await ctx.storage.url(relativo);
    await ctx.db.transaction().execute(async (trx) => {
      const produto = await trx.selectFrom('produtos').select(['id', 'imagem_url'])
        .where('id', '=', produtoId).where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
        .forUpdate().executeTakeFirst();
      if (!produto) return;
      const atualizada = await trx.updateTable('produto_imagens').set({ url_armazenada: url })
        .where('id', '=', imagem.id).where('produto_id', '=', produtoId).where('empresa_id', '=', empresaId)
        .where('url', '=', imagem.url).where('url_armazenada', 'is', null)
        .returning('principal').executeTakeFirst();
      if (!atualizada) return;
      if (atualizada.principal) {
        await trx.updateTable('produtos').set({ imagem_url: url })
          .where('id', '=', produtoId).where('empresa_id', '=', empresaId).execute();
      }
      armazenadas++;
    });
  }

  if (armazenadas) ctx.io.to('empresa:' + empresaId).emit('sync:bling', { fotos: armazenadas });
  if (falhaTemporaria) {
    throw new Error('Falha transitória ao baixar parte das fotos do Bling.');
  }
  return { armazenadas, indisponiveis };
}
