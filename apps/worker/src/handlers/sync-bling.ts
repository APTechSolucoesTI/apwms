import type { WorkerContext } from '../context.js';
import { BlingRateLimiter, BlingThrottleError, blingRateScope, sql } from '@wms/db';
import { UnrecoverableError } from 'bullmq';
import { BlingClient, isBlingApiError, readBlingAuth } from '../integrations/bling-client.js';
import { syncEstruturas, syncProdutos, type BlingProduto } from './sync-bling-produtos.js';
import { criarJobFotosBling } from './cache-imagens-bling.js';

type BlingSaldo = {
  produto: { id: number; codigo?: string };
  saldoFisicoTotal: number;
  saldoVirtualTotal: number;
};

type BlingDeposito = { id: number; descricao: string; situacao: number; padrao: boolean };

type BlingAnuncioList = {
  id: number;
  titulo: string;
  situacao: number;
  anuncioLoja?: { id?: string };
  preco?: number;
};

type BlingAnuncioDetalhe = {
  id: number;
  produto?: { id?: number };
  anuncioLoja?: { id?: string };
};

type BlingCanalVenda = {
  id: number;
  descricao?: string;
  tipo?: string;
  situacao?: number;
};

const PAGINA = 100;
const LOTE_SALDOS = 100;

type Contadores = {
  depositos: number;
  produtos: number;
  kits: number;
  componentes: number;
  saldos: number;
  anuncios: number;
  erros: number;
  amostrasErro: string[];
};

async function abrirLog(
  ctx: WorkerContext,
  empresaId: string,
  tipo: string,
  integracaoId?: string,
): Promise<string> {
  const row = await ctx.db
    .insertInto('sincronizacao_log')
    .values({
      empresa_id: empresaId,
      provedor: 'bling',
      tipo,
      status: 'processando',
      integracao_id: integracaoId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function fecharLog(
  ctx: WorkerContext,
  logId: string,
  status: 'concluido' | 'erro',
  dados: {
    encontrados?: number;
    sincronizados?: number;
    erros?: number;
    detalhes?: Record<string, unknown>;
    erro?: string;
  },
) {
  await ctx.db
    .updateTable('sincronizacao_log')
    .set({
      status,
      total_encontrado: dados.encontrados ?? 0,
      total_sincronizado: dados.sincronizados ?? 0,
      total_erro: dados.erros ?? 0,
      detalhes: dados.detalhes ?? {},
      erro: dados.erro ?? null,
      finalizado_em: new Date(),
    })
    .where('id', '=', logId)
    .execute()
    .catch(() => undefined);
}

export async function handleSyncBling(
  ctx: WorkerContext,
  job: { repeatJobKey?: string; data?: {
    empresaId?: string;
    integracaoId?: string;
    modo?: 'completo' | 'incremental' | 'produto' | 'saldo';
    produtoBlingId?: number;
    verificarExclusao?: boolean;
  } },
) {
  if (!ctx.env.BLING_REQUESTS_ENABLED) throw new UnrecoverableError('As chamadas do WMS ao Bling estão pausadas.');
  const empresaId = job.data?.empresaId;
  if (!empresaId) throw new UnrecoverableError('Sync Bling exige empresaId.');
  const integracaoId = job.data?.integracaoId;
  const modo = job.data?.modo ?? (job.repeatJobKey ? 'incremental' : null);
  if (!modo) return { ignorado: 'carga_legada_sem_solicitacao_atual' };
  const agora = new Date();
  const produtoBlingId = job.data?.produtoBlingId;
  if ((modo === 'produto' || modo === 'saldo') && !produtoBlingId) {
    throw new UnrecoverableError('Produto Bling ausente.');
  }
  let atualizacaoDesde: Date | undefined;
  if (modo === 'incremental') {
    if (ctx.env.WORKER_SYNC_EVERY_SECONDS === 0) return { ignorado: 'reconciliacao_periodica_desativada' };
    if (!integracaoId) return { ignorado: 'conexao_ausente' };
    const ultimaSync = await ctx.db.selectFrom('sincronizacao_log')
      .select(['iniciado_em', 'detalhes'])
      .where('empresa_id', '=', empresaId)
      .where('integracao_id', '=', integracaoId)
      .where('provedor', '=', 'bling')
      .where('tipo', 'in', ['tudo', 'incremental'])
      .where('status', '=', 'concluido')
      .orderBy('iniciado_em', 'desc')
      .executeTakeFirst();
    if (!ultimaSync) return { ignorado: 'aguardando_carga_inicial' };
    const detalhes = ultimaSync.detalhes as { marco_catalogo?: string };
    const marco = detalhes.marco_catalogo ? Date.parse(detalhes.marco_catalogo) : NaN;
    atualizacaoDesde = new Date((Number.isFinite(marco) ? marco : ultimaSync.iniciado_em.getTime()) - 60_000);
    if (agora.getTime() - atualizacaoDesde.getTime() >= 365 * 86_400_000) {
      throw new UnrecoverableError('A última carga bem-sucedida é antiga. Solicite uma sincronização completa.');
    }
  }
  const tipo = modo === 'completo' ? 'tudo' : modo;
  const logId = await abrirLog(ctx, empresaId, tipo, integracaoId);
  const inicio = Date.now();
  const contadores: Contadores = {
    depositos: 0,
    produtos: 0,
    kits: 0,
    componentes: 0,
    saldos: 0,
    anuncios: 0,
    erros: 0,
    amostrasErro: [],
  };

  const registrarErro = (mensagem: string) => {
    contadores.erros += 1;
    if (contadores.amostrasErro.length < 5) contadores.amostrasErro.push(mensagem);
  };

  try {
    const auth = await readBlingAuth(
      ctx.db,
      empresaId,
      ctx.env.CREDENTIALS_ENCRYPTION_KEY,
      integracaoId,
    );
    if (!auth) throw new UnrecoverableError('Integração Bling não conectada para esta empresa.');
    if (!auth.accountId) {
      throw new UnrecoverableError('A conta Bling desta conexão precisa ser identificada. Autorize-a novamente antes de sincronizar.');
    }
    const origemId = auth.integrationId;
    const cargaDesde = modo === 'completo'
      ? (await ctx.db.updateTable('integracao_bling')
        .set({ carga_catalogo_desde: sql<Date>`coalesce(carga_catalogo_desde, clock_timestamp())` })
        .where('empresa_id', '=', empresaId).where('id', '=', origemId)
        .returning('carga_catalogo_desde').executeTakeFirstOrThrow()).carga_catalogo_desde ?? undefined
      : undefined;
    const client = new BlingClient(
      ctx.db,
      auth,
      auth.clientSecret,
      ctx.env.CREDENTIALS_ENCRYPTION_KEY,
      new BlingRateLimiter(ctx.redis, blingRateScope(auth.accountId, origemId)),
    );

    if (modo === 'completo') await syncDepositos(ctx, client, empresaId, contadores, registrarErro, origemId);
    if (modo === 'saldo' && produtoBlingId) {
      await syncSaldos(ctx, client, empresaId, [{ id: produtoBlingId }], contadores, registrarErro, origemId);
    }
    const produtos = modo === 'saldo' ? [] : await syncProdutos(
      ctx,
      client,
      empresaId,
      contadores,
      registrarErro,
      origemId,
      {
        produtoBlingId,
        dataAlteracaoInicial: atualizacaoDesde && dataBling(atualizacaoDesde),
        dataAlteracaoFinal: atualizacaoDesde && dataBling(agora),
        cargaDesde,
        enfileirarFotos: (produtoId) => criarJobFotosBling(ctx, { empresaId, integracaoId: origemId, produtoId }),
      },
    ).catch(async (error: unknown) => {
      if (modo !== 'produto' || !job.data?.verificarExclusao || !produtoBlingId
          || !isBlingApiError(error) || error.statusCode !== 404) throw error;
      await ctx.db.updateTable('produtos').set({ situacao: 'I', atualizado_em: new Date() })
        .where('empresa_id', '=', empresaId).where('integracao_id', '=', origemId)
        .where('id_bling', '=', produtoBlingId).execute();
      return [];
    });
    ctx.log.info({ empresaId, integracaoId, produtos: produtos.length }, 'Sync Bling: produtos concluído');
    await syncEstruturas(ctx, client, empresaId, produtos, contadores, registrarErro, origemId, cargaDesde);
    ctx.log.info({ empresaId, integracaoId, kits: contadores.kits }, 'Sync Bling: estruturas concluído');
    await syncSaldos(ctx, client, empresaId, produtos, contadores, registrarErro, origemId);
    ctx.log.info({ empresaId, integracaoId, saldos: contadores.saldos }, 'Sync Bling: saldos concluído');
    if (modo === 'completo') await syncAnuncios(ctx, client, empresaId, contadores, registrarErro, origemId);

    await fecharLog(ctx, logId, contadores.erros > 0 ? 'erro' : 'concluido', {
      encontrados: produtos.length,
      sincronizados: contadores.produtos,
      erros: contadores.erros,
      erro: contadores.erros > 0 ? `${contadores.erros} erro(s) durante a sincronização.` : undefined,
      detalhes: {
        integracao_id: integracaoId ?? null,
        marco_catalogo: (cargaDesde ?? agora).toISOString(),
        depositos: contadores.depositos,
        produtos: contadores.produtos,
        kits_com_composicao: contadores.kits,
        componentes: contadores.componentes,
        saldos_atualizados: contadores.saldos,
        anuncios_mlb: contadores.anuncios,
        requisicoes_bling: client.requisicoesUsadas,
        amostras_erro: contadores.amostrasErro,
        duracao_ms: Date.now() - inicio,
      },
    });
    if (modo === 'completo' && contadores.erros === 0) {
      await ctx.db.updateTable('integracao_bling').set({ carga_catalogo_desde: null })
        .where('empresa_id', '=', empresaId).where('id', '=', origemId).execute();
    }

    ctx.log.info({ empresaId, integracaoId, ...contadores, amostrasErro: undefined }, 'Sync Bling concluído');
    ctx.io.to(`empresa:${empresaId}`).emit('sync:bling', {
      produtos: contadores.produtos,
      erros: contadores.erros,
    });
    return { produtos: contadores.produtos, erros: contadores.erros };
  } catch (error) {
    const mensagem = error instanceof Error ? error.message : String(error);
    await fecharLog(ctx, logId, 'erro', {
      erros: contadores.erros + 1,
      erro: mensagem,
      detalhes: {
        depositos: contadores.depositos,
        produtos: contadores.produtos,
        kits_com_composicao: contadores.kits,
        componentes: contadores.componentes,
        saldos_atualizados: contadores.saldos,
        anuncios_mlb: contadores.anuncios,
        amostras_erro: contadores.amostrasErro,
        ...(error instanceof BlingThrottleError && {
          limite_bling: { origem: error.origin, periodo: error.period, retentar_apos_ms: error.retryAfterMs },
        }),
        duracao_ms: Date.now() - inicio,
      },
    });
    ctx.log.error({ empresaId, error: mensagem }, 'Sync Bling falhou');
    if (modo === 'completo' || (error instanceof BlingThrottleError && error.kind === 'daily')) {
      throw new UnrecoverableError(mensagem);
    }
    if (isBlingApiError(error) && error.statusCode >= 400 && error.statusCode < 500
        && error.statusCode !== 408 && error.statusCode !== 425) {
      throw new UnrecoverableError(mensagem);
    }
    throw error;
  }
}

function propagarFalhaCritica(error: unknown) {
  if (error instanceof BlingThrottleError) throw error;
  if (isBlingApiError(error) && ![404, 403].includes(error.statusCode)) throw error;
  if (error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')) throw error;
}

const dataBlingFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function dataBling(data: Date): string {
  return dataBlingFormatter.format(data);
}

async function syncDepositos(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  contadores: Contadores,
  registrarErro: (m: string) => void,
  integracaoId?: string,
) {
  try {
    const depositos = await client.data<BlingDeposito[]>('/depositos', { query: { limite: 100 } });
    for (const deposito of depositos ?? []) {
      await ctx.db
        .insertInto('depositos')
        .values({
          empresa_id: empresaId,
          integracao_id: integracaoId ?? null,
          descricao: deposito.descricao,
          padrao: deposito.padrao ?? false,
          ativo: deposito.situacao === 1,
        })
        .execute()
        .catch(() =>
          ctx.db
            .updateTable('depositos')
            .set({
              descricao: deposito.descricao,
              padrao: deposito.padrao ?? false,
              ativo: deposito.situacao === 1,
            })
            .where('empresa_id', '=', empresaId)
            .where('descricao', '=', deposito.descricao)
            .execute(),
        );
      contadores.depositos += 1;
    }
  } catch (error) {
    propagarFalhaCritica(error);
    registrarErro(`depósitos: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function syncSaldos(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  produtos: Pick<BlingProduto, 'id'>[],
  contadores: Contadores,
  registrarErro: (m: string) => void,
  integracaoId?: string,
) {
  const ids = produtos.map((p) => p.id);
  for (let i = 0; i < ids.length; i += LOTE_SALDOS) {
    const lote = ids.slice(i, i + LOTE_SALDOS);
    let saldos: BlingSaldo[] = [];
    try {
      const resposta = await client.data<BlingSaldo[]>('/estoques/saldos', {
        query: { 'idsProdutos[]': lote },
      });
      saldos = Array.isArray(resposta) ? resposta : [];
    } catch (error) {
      propagarFalhaCritica(error);
      registrarErro(`saldos (lote ${i / LOTE_SALDOS + 1}): ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const saldo of saldos) {
      try {
        await ctx.db
          .updateTable('produtos')
          .set({
            saldo_fisico: saldo.saldoFisicoTotal ?? 0,
            saldo_virtual: saldo.saldoVirtualTotal ?? 0,
            atualizado_em: new Date(),
          })
          .where('empresa_id', '=', empresaId)
          .where('id_bling', '=', saldo.produto.id)
          .where('integracao_id', '=', integracaoId ?? null)
          .execute();
        contadores.saldos += 1;
      } catch (error) {
        registrarErro(
          `saldo produto ${saldo.produto.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

/**
 * Descobre os canais de venda (lojas) do Bling vinculados ao Mercado Livre.
 * O endpoint /anuncios exige o idLoja, então precisamos dessa lista antes de
 * listar anúncios. O tipo do canal vem em variações ("Mercado Livre",
 * "MercadoLivre", "MercadoLivre Full", ...), por isso a comparação é flexível.
 */
async function listarLojasMercadoLivre(
  client: BlingClient,
  registrarErro: (m: string) => void,
): Promise<number[]> {
  const ids = new Set<number>();
  let pagina = 1;
  for (;;) {
    let canais: BlingCanalVenda[] = [];
    try {
      const resposta = await client.data<BlingCanalVenda[]>('/canais-venda', {
        query: { pagina, limite: PAGINA },
      });
      canais = Array.isArray(resposta) ? resposta : [];
    } catch (error) {
      propagarFalhaCritica(error);
      registrarErro(
        `canais de venda (página ${pagina}): ${error instanceof Error ? error.message : String(error)}`,
      );
      break;
    }
    if (!canais.length) break;

    for (const canal of canais) {
      const tipo = (canal.tipo ?? '').toLowerCase();
      const descricao = (canal.descricao ?? '').toLowerCase();
      const ehMercadoLivre =
        tipo.replace(/\s+/g, '').includes('mercadolivre') ||
        descricao.replace(/\s+/g, '').includes('mercadolivre');
      // situacao 1 = habilitado; canal desabilitado não lista anúncios.
      if (ehMercadoLivre && canal.situacao !== 2 && canal.id) ids.add(canal.id);
    }

    if (canais.length < PAGINA) break;
    pagina += 1;
    if (pagina > 50) break;
  }
  return [...ids];
}

/**
 * Mapaia anúncios do Mercado Livre (vinculados no Bling) ao SKU do produto.
 * Listagem traz o MLB em anuncioLoja.id; o detalhe traz produto.id (Bling).
 */
async function syncAnuncios(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  contadores: Contadores,
  registrarErro: (m: string) => void,
  integracaoId?: string,
) {
  // O endpoint /anuncios exige idLoja (o canal de venda). Descobrimos o da
  // integração Mercado Livre; sem ele a API recusa a listagem.
  const lojas = await listarLojasMercadoLivre(client, registrarErro);
  if (!lojas.length) return;

  // O Bling só devolve anúncios da loja (idLoja) solicitada, então percorremos
  // cada loja Mercado Livre e paginamos dentro dela.
  //
  // O detalhe de cada anúncio (que traz produto.id) é uma requisição por
  // anúncio — com centenas de anúncios isso estoura o orçamento. Por isso os
  // anúncios já mapeados são pulados: só buscamos o detalhe dos que ainda
  // não têm vínculo salvo.
  const jaMapeados = await ctx.db
    .selectFrom('mlb_sku_map')
    .select('mlb_id')
    .where('empresa_id', '=', empresaId)
    .where('integracao_id', '=', integracaoId ?? null)
    .execute();
  const mapeados = new Set(jaMapeados.map((row) => row.mlb_id));

  for (const idLoja of lojas) {
    let pagina = 1;
    for (;;) {
      let anuncios: BlingAnuncioList[] = [];
      try {
        const resposta = await client.data<BlingAnuncioList[]>('/anuncios', {
          query: {
            tipoIntegracao: 'MercadoLivre',
            idLoja,
            pagina,
            limite: PAGINA,
          },
        });
        anuncios = Array.isArray(resposta) ? resposta : [];
      } catch (error) {
        propagarFalhaCritica(error);
        registrarErro(
          `anúncios (loja ${idLoja}, página ${pagina}): ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
      if (!anuncios.length) break;

      for (const anuncio of anuncios) {
        const mlbId = anuncio.anuncioLoja?.id;
        if (!mlbId) continue;
        // Já temos o vínculo MLB↔SKU: não gastamos requisição com o detalhe.
        if (mapeados.has(mlbId)) {
          contadores.anuncios += 1;
          continue;
        }
        let produtoBlingId: number | undefined;
        try {
          const detalhe = await client.data<BlingAnuncioDetalhe>(`/anuncios/${anuncio.id}`, {
            query: { tipoIntegracao: 'MercadoLivre', idLoja },
          });
          produtoBlingId = detalhe?.produto?.id;
        } catch (error) {
          propagarFalhaCritica(error);
          registrarErro(
            `anúncio ${anuncio.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }
        if (!produtoBlingId) continue;

        try {
          const produto = await ctx.db
            .selectFrom('produtos')
            .select(['id', 'codigo'])
            .where('empresa_id', '=', empresaId)
            .where('id_bling', '=', produtoBlingId)
            .where('integracao_id', '=', integracaoId ?? null)
            .executeTakeFirst();
          if (!produto) continue;

          await ctx.db
            .insertInto('mlb_sku_map')
            .values({
              empresa_id: empresaId,
              integracao_id: integracaoId ?? null,
              mlb_id: mlbId,
              sku: produto.codigo,
              produto_id: produto.id,
              tipo_integracao: 'MercadoLivre',
              atualizado_em: new Date(),
            })
            .onConflict((oc) =>
              oc.columns(['empresa_id', 'integracao_id', 'mlb_id', 'sku']).doUpdateSet({
                produto_id: produto.id,
                integracao_id: integracaoId ?? null,
                atualizado_em: new Date(),
              }),
            )
            .execute();

          // Espelha o MLB no produto: a listagem mostra os MLBs associados
          // e a busca por MLB precisa encontrar o produto.
          const mlbsDoProduto = await ctx.db
            .selectFrom('mlb_sku_map')
            .select('mlb_id')
            .where('empresa_id', '=', empresaId)
            .where('produto_id', '=', produto.id)
            .execute();
          await ctx.db
            .updateTable('produtos')
            .set({
              mlb_ids: mlbsDoProduto.map((m) => m.mlb_id),
              atualizado_em: new Date(),
            })
            .where('id', '=', produto.id)
            .execute();

          mapeados.add(mlbId);
          contadores.anuncios += 1;
        } catch (error) {
          registrarErro(
            `vínculo MLB ${mlbId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (anuncios.length < PAGINA) break;
      pagina += 1;
      if (pagina > 100) break;
    }
  }
}
