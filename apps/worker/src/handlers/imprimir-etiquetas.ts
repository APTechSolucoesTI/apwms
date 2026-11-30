import type { WorkerContext } from '../context.js';
import { MlClient, readMlAuth } from '../integrations/ml-client.js';
import { Readable } from 'node:stream';

type JobData = { remessaId: string; empresaId: string };

/**
 * Baixa as etiquetas de volume (PDF/ZPL) da remessa e as guarda no armazenamento.
 * As rotas de etiqueta do Mercado Livre precisam de confirmação em conta de teste:
 * o cliente tenta os caminhos candidatos e ignora 404.
 */
const ROTAS_ETIQUETAS = [
  (id: string) => `/stock/fulfillment/operations/${id}/labels`,
  (id: string) => `/stock/fulfillment/operations/${id}/print_labels`,
  (id: string) => `/stock/fulfillment/labels/${id}`,
];

export async function handleImprimirEtiquetas(ctx: WorkerContext, job: { data: JobData }) {
  const { remessaId, empresaId } = job.data;
  const remessa = await ctx.db
    .selectFrom('remessas_full')
    .selectAll()
    .where('id', '=', remessaId)
    .where('empresa_id', '=', empresaId)
    .executeTakeFirst();
  if (!remessa) throw new Error('Remessa não encontrada.');

  const auth = await readMlAuth(ctx.db, empresaId, ctx.env.CREDENTIALS_ENCRYPTION_KEY);
  if (!auth) throw new Error('Integração Mercado Livre não conectada.');
  const client = new MlClient(ctx.db, auth, auth.clientSecret, ctx.env.CREDENTIALS_ENCRYPTION_KEY);

  for (const rota of ROTAS_ETIQUETAS) {
    const path = rota(remessa.id_remessa_ml);
    try {
      const response = await fetch(`https://api.mercadolibre.com${path}`, {
        headers: { Authorization: `Bearer ${auth.accessToken}` },
      });
      if (!response.ok) continue;

      const tipo = response.headers.get('content-type') ?? '';
      const extensao = tipo.includes('pdf') ? 'pdf' : tipo.includes('zpl') ? 'zpl' : 'bin';
      const chave = `etiquetas/${remessa.id_remessa_ml}/${Date.now()}.${extensao}`;
      const buffer = Buffer.from(await response.arrayBuffer());
      await ctx.storage.write(chave, Readable.from(buffer));
      const url = await ctx.storage.url(chave);

      await ctx.db
        .insertInto('remessa_volumes')
        .values({
          remessa_id: remessaId,
          numero_volume: remessa.id_remessa_ml,
          etiqueta_url: url,
          etiqueta_tipo: extensao,
        })
        .execute();

      await ctx.db
        .updateTable('remessas_full')
        .set({ etiquetas_baixadas_em: new Date(), atualizado_em: new Date() })
        .where('id', '=', remessaId)
        .execute();
      return { baixado: true, url };
    } catch {
      continue;
    }
  }

  ctx.log.warn({ remessaId }, 'Nenhuma rota de etiquetas respondeu.');
  return { baixado: false };
}
