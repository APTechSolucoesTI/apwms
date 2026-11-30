import type { WorkerContext } from '../context.js';
import { MlClient, MlApiError, readMlAuth } from '../integrations/ml-client.js';

type MlOperacao = {
  id: string;
  seller_id?: string;
  inventory_id?: string;
  date_created?: string;
  type?: string;
  detail?: { available_quantity?: number };
  result?: unknown;
  external_references?: { type: string; value: string }[];
};

type MlOperacaoBusca = {
  paging?: { total?: number; scroll?: string | null };
  results?: MlOperacao[];
};

type MlItem = {
  id: string;
  title?: string;
  sku?: string;
  seller_sku?: string;
  inventory_id?: string;
  available_quantity?: number;
  status?: string;
  variations?: { id: number; attributes?: { name: string; value_name: string }[] }[];
};

/**
 * Rotas candidatas do Mercado Livre para operações de estoque/inbound.
 * A documentação oficial (developers.mercadolivre.com.br/pt_br/envios-fulfillment)
 * descreve "/stock/fulfillment/operations" como o recurso de operações;
 * a forma exata de filtrar remessas de entrada precisa ser confirmada em conta de teste.
 */
const ROTAS_OPERACOES = [
  '/stock/fulfillment/operations/inbound',
  '/stock/fulfillment/operations',
];

const TIPOS_INBOUND = ['INBOUND_RECEPTION', 'INBOUND', 'RECEPTION'];

export async function handleSyncMl(ctx: WorkerContext, job: { data?: { empresaId?: string } }) {
  const empresaId = job.data?.empresaId;
  if (!empresaId) throw new Error('Sync ML exige empresaId.');

  const logRow = await ctx.db
    .insertInto('sincronizacao_log')
    .values({ empresa_id: empresaId, provedor: 'ml', tipo: 'remessas', status: 'processando' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const logId = logRow.id;
  const inicio = Date.now();

  const finalizar = async (
    status: 'concluido' | 'erro',
    dados: { sincronizados?: number; erros?: number; erro?: string; detalhes?: Record<string, unknown> },
  ) => {
    await ctx.db
      .updateTable('sincronizacao_log')
      .set({
        status,
        total_sincronizado: dados.sincronizados ?? 0,
        total_erro: dados.erros ?? 0,
        erro: dados.erro ?? null,
        detalhes: { ...(dados.detalhes ?? {}), duracao_ms: Date.now() - inicio },
        finalizado_em: new Date(),
      })
      .where('id', '=', logId)
      .execute()
      .catch(() => undefined);
  };

  try {
    const auth = await readMlAuth(ctx.db, empresaId, ctx.env.CREDENTIALS_ENCRYPTION_KEY);
    if (!auth) throw new Error('Integração Mercado Livre não conectada para esta empresa.');
    const client = new MlClient(ctx.db, auth, auth.clientSecret, ctx.env.CREDENTIALS_ENCRYPTION_KEY);

    const sellerId = auth.userId;
    if (!sellerId) throw new Error('Usuário do Mercado Livre não identificado na integração.');

    const operacoes = await listarOperacoes(ctx, client, sellerId);
    let importadas = 0;
    let erros = 0;
    const amostras: string[] = [];
    for (const operacao of operacoes) {
      try {
        await importarOperacao(ctx, client, empresaId, operacao);
        importadas += 1;
      } catch (error) {
        erros += 1;
        const mensagem = error instanceof Error ? error.message : String(error);
        if (amostras.length < 5) amostras.push(mensagem);
      }
    }

    await finalizar(erros > 0 ? 'erro' : 'concluido', {
      sincronizados: importadas,
      erros,
      erro: erros > 0 ? `${erros} remessa(s) com erro.` : undefined,
      detalhes: { operacoes_encontradas: operacoes.length, amostras_erro: amostras },
    });

    ctx.log.info({ empresaId, operacoes: importadas, erros }, 'Sync ML concluído');
    ctx.io.to(`empresa:${empresaId}`).emit('sync:ml', { operacoes: importadas, erros });
    return { operacoes: importadas, erros };
  } catch (error) {
    const mensagem = error instanceof Error ? error.message : String(error);
    await finalizar('erro', { erros: 1, erro: mensagem });
    ctx.log.error({ empresaId, error: mensagem }, 'Sync ML falhou');
    throw error;
  }
}

async function listarOperacoes(
  ctx: WorkerContext,
  client: MlClient,
  sellerId: string,
): Promise<MlOperacao[]> {
  const resultado = await client.tryPaths<MlOperacaoBusca>(ROTAS_OPERACOES, {
    seller_id: sellerId,
    limit: 100,
  });
  if (!resultado) {
    ctx.log.warn('Nenhuma rota de operações de estoque do ML respondeu.');
    return [];
  }
  const resultados = resultado.data?.results ?? [];
  // Prioriza operações de recepção (inbound) quando o tipo está disponível.
  const inbound = resultados.filter((op) => TIPOS_INBOUND.includes((op.type ?? '').toUpperCase()));
  return inbound.length ? inbound : resultados;
}

async function importarOperacao(
  ctx: WorkerContext,
  client: MlClient,
  empresaId: string,
  operacao: MlOperacao,
) {
  const detalhe = await client.tryPaths<MlOperacao>([`/stock/fulfillment/operations/${operacao.id}`]);
  const dados = detalhe?.data ?? operacao;
  const inboundId =
    dados.external_references?.find((ref) => ref.type === 'inbound_id')?.value ?? operacao.id;

  const itens = await listarItensOperacao(ctx, client, dados, sellerIdFallback(operacao));

  const existente = await ctx.db
    .selectFrom('remessas_full')
    .select('id')
    .where('empresa_id', '=', empresaId)
    .where('id_remessa_ml', '=', inboundId)
    .executeTakeFirst();

  const valores = {
    status: dados.type ?? 'desconhecido',
    data_criacao: dados.date_created ? new Date(dados.date_created) : null,
    qtd_itens: itens.length,
    qtd_itens_confirmados: itens.length,
    atualizado_em: new Date(),
  };

  let remessaId: string;
  if (existente) {
    await ctx.db.updateTable('remessas_full').set(valores).where('id', '=', existente.id).execute();
    remessaId = existente.id;
  } else {
    const saved = await ctx.db
      .insertInto('remessas_full')
      .values({ empresa_id: empresaId, id_remessa_ml: inboundId, status_wms: 'rascunho', ...valores })
      .returning('id')
      .executeTakeFirstOrThrow();
    remessaId = saved.id;
  }

  // Reimportar não pode duplicar itens: a lista do ML é a fonte e substitui a anterior.
  await ctx.db.deleteFrom('remessa_itens').where('remessa_id', '=', remessaId).execute();

  for (const item of itens) {
    const mapeamento = await ctx.db
      .selectFrom('mlb_sku_map')
      .select(['sku', 'produto_id'])
      .where('empresa_id', '=', empresaId)
      .where('mlb_id', '=', item.id)
      .executeTakeFirst();

    const sku = mapeamento?.sku ?? item.seller_sku ?? item.sku ?? null;
    const produto = mapeamento?.produto_id
      ? await ctx.db
          .selectFrom('produtos')
          .select(['localizacao_wms', 'nome', 'imagem_url', 'gtin'])
          .where('id', '=', mapeamento.produto_id)
          .executeTakeFirst()
      : null;

    await ctx.db
      .insertInto('remessa_itens')
      .values({
        remessa_id: remessaId,
        inventory_id: item.inventory_id ?? null,
        sku,
        mlb_id: item.id,
        produto_id: mapeamento?.produto_id ?? null,
        titulo: item.title ?? produto?.nome ?? null,
        ean: produto?.gtin ?? null,
        qtd_solicitada: item.available_quantity ?? 0,
        qtd_confirmada: item.available_quantity ?? 0,
        bin: produto?.localizacao_wms ?? null,
        status_item: 'pendente',
      })
      .execute();
  }
}

function sellerIdFallback(operacao: MlOperacao): string | undefined {
  return operacao.seller_id;
}

async function listarItensOperacao(
  ctx: WorkerContext,
  client: MlClient,
  operacao: MlOperacao,
  sellerId: string | undefined,
): Promise<MlItem[]> {
  // Detalhe da operação pode conter a lista de itens com inventory_id e quantidade.
  const detalhes = operacao as unknown as {
    items?: MlItem[];
    detail?: { items?: MlItem[] };
    result?: { items?: MlItem[] };
  };
  const embutidos =
    detalhes.items ?? detalhes.detail?.items ?? detalhes.result?.items ?? [];
  if (embutidos.length) return embutidos;

  // Fallback: busca os itens do seller e filtra pelos inventory_ids da operação.
  const seller = sellerId ?? (operacao as unknown as { seller_id?: string }).seller_id;
  if (!seller) return [];
  const busca = await client.tryPaths<{ results?: MlItem[] }>([
    `/users/${seller}/items/search`,
    `/stock/fulfillment/items`,
  ]);
  const resultados = busca?.data?.results ?? [];
  const idsOperacao = new Set(
    (operacao.external_references ?? []).map((ref) => ref.value).filter(Boolean),
  );
  if (!idsOperacao.size) return resultados;
  return resultados.filter((item) => idsOperacao.has(item.inventory_id ?? item.id));
}
