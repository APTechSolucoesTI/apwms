import type { WorkerContext } from '../context.js';
import { BlingClient, isBlingApiError, readBlingAuth } from '../integrations/bling-client.js';

type BlingProduto = {
  id: number;
  idProdutoPai?: number | null;
  nome: string;
  codigo?: string;
  preco?: number;
  precoCusto?: number;
  tipo: string;
  situacao: string;
  formato: string;
  descricaoCurta?: string;
  descricaoComplementar?: string;
  imagemURL?: string;
  unidade?: string;
  gtin?: string;
  gtinEmbalagem?: string;
  categoria?: { id: number };
  tributacao?: { ncm?: string; grupoProduto?: { id: number } };
  estoque?: {
    minimo?: number;
    maximo?: number;
    localizacao?: string;
    saldoVirtualTotal?: number;
  };
};

type BlingEstrutura = {
  tipoEstoque?: string;
  lancamentoEstoque?: string;
  componentes?: { produto?: { id: number }; quantidade?: number }[];
};

type BlingSaldo = {
  produto: { id: number; codigo?: string };
  saldoFisicoTotal: number;
  saldoVirtualTotal: number;
  depositos?: { id: number; saldoFisico?: number; saldoVirtual?: number }[];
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

const PAGINA = 100;
const LOTE_SALDOS = 100;

export async function handleSyncBling(ctx: WorkerContext, job: { data?: { empresaId?: string } }) {
  const empresaId = job.data?.empresaId;
  if (!empresaId) throw new Error('Sync Bling exige empresaId.');
  const auth = await readBlingAuth(ctx.db, empresaId, ctx.env.CREDENTIALS_ENCRYPTION_KEY);
  if (!auth) throw new Error('Integração Bling não conectada para esta empresa.');
  const client = new BlingClient(ctx.db, auth, '', ctx.env.CREDENTIALS_ENCRYPTION_KEY);

  await syncDepositos(ctx, client, empresaId);
  const produtos = await syncProdutos(ctx, client, empresaId);
  await syncEstruturas(ctx, client, empresaId, produtos);
  await syncSaldos(ctx, client, empresaId, produtos);
  await syncAnuncios(ctx, client, empresaId);

  ctx.log.info({ empresaId, produtos: produtos.length }, 'Sync Bling concluído');
  return { produtos: produtos.length };
}

async function syncDepositos(ctx: WorkerContext, client: BlingClient, empresaId: string) {
  const depositos = await client.data<BlingDeposito[]>('/depositos', { query: { limite: 100 } });
  for (const deposito of depositos ?? []) {
    await ctx.db
      .insertInto('depositos')
      .values({
        empresa_id: empresaId,
        descricao: deposito.descricao,
        padrao: deposito.padrao ?? false,
        ativo: deposito.situacao === 1,
      })
      .execute()
      .catch(() =>
        ctx.db
          .updateTable('depositos')
          .set({ descricao: deposito.descricao, padrao: deposito.padrao ?? false, ativo: deposito.situacao === 1 })
          .where('empresa_id', '=', empresaId)
          .where('descricao', '=', deposito.descricao)
          .execute(),
      );
  }
}

async function syncProdutos(ctx: WorkerContext, client: BlingClient, empresaId: string): Promise<BlingProduto[]> {
  const produtos: BlingProduto[] = [];
  let pagina = 1;
  for (;;) {
    const page = await client.data<BlingProduto[]>('/produtos', {
      query: { pagina, limite: PAGINA, criterio: 5 },
    });
    const lote = Array.isArray(page) ? page : [];
    produtos.push(...lote);
    if (lote.length < PAGINA) break;
    pagina += 1;
    if (pagina > 200) break; // limite defensivo
  }

  for (const produto of produtos) {
    const codigo = produto.codigo?.trim() || `BLING-${produto.id}`;
    const valores = {
      id_bling: produto.id,
      codigo,
      nome: produto.nome,
      tipo: produto.tipo || 'P',
      situacao: produto.situacao || 'A',
      formato: produto.formato || 'S',
      unidade: produto.unidade ?? null,
      gtin: produto.gtin ?? null,
      preco: produto.preco ?? null,
      preco_custo: produto.precoCusto ?? null,
      ncm: produto.tributacao?.ncm ?? null,
      categoria_id: produto.categoria?.id ?? null,
      imagem_url: produto.imagemURL ?? null,
      descricao_curta: produto.descricaoCurta ?? null,
      descricao_complementar: produto.descricaoComplementar ?? null,
      localizacao_wms: produto.estoque?.localizacao ?? null,
      estoque_minimo: produto.estoque?.minimo ?? 0,
      estoque_maximo: produto.estoque?.maximo ?? 0,
      atualizado_em: new Date(),
    };
    const existente = await ctx.db
      .selectFrom('produtos')
      .select('id')
      .where('empresa_id', '=', empresaId)
      .where('id_bling', '=', produto.id)
      .executeTakeFirst();
    if (existente) {
      await ctx.db.updateTable('produtos').set(valores).where('id', '=', existente.id).execute();
    } else {
      await ctx.db.insertInto('produtos').values({ empresa_id: empresaId, ...valores }).execute();
    }
  }
  return produtos;
}

async function syncEstruturas(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  produtos: BlingProduto[],
) {
  const kits = produtos.filter((p) => p.formato === 'E');
  for (const kit of kits) {
    let estrutura: BlingEstrutura | null = null;
    try {
      estrutura = await client.data<BlingEstrutura>(`/produtos/estruturas/${kit.id}`);
    } catch (error) {
      if (isBlingApiError(error) && error.statusCode === 404) continue;
      throw error instanceof Error ? error : new Error(String(error));
    }
    if (!estrutura?.componentes?.length) continue;

    const pai = await ctx.db
      .selectFrom('produtos')
      .select('id')
      .where('empresa_id', '=', empresaId)
      .where('id_bling', '=', kit.id)
      .executeTakeFirst();
    if (!pai) continue;

    await ctx.db.deleteFrom('produto_composicoes').where('produto_pai_id', '=', pai.id).execute();

    // Produto com composição é separado item a item no coletor.
    await ctx.db
      .updateTable('produtos')
      .set({ modo_separacao: 'kit', atualizado_em: new Date() })
      .where('id', '=', pai.id)
      .execute();

    for (const componente of estrutura.componentes) {
      const componenteId = componente.produto?.id;
      if (!componenteId) continue;
      const filho = await ctx.db
        .selectFrom('produtos')
        .select('id')
        .where('empresa_id', '=', empresaId)
        .where('id_bling', '=', componenteId)
        .executeTakeFirst();
      if (!filho) continue; // componente ainda não sincronizado; será preenchido na próxima rodada
      await ctx.db
        .insertInto('produto_composicoes')
        .values({
          produto_pai_id: pai.id,
          componente_id: filho.id,
          quantidade: componente.quantidade ?? 1,
          tipo_estoque: estrutura.tipoEstoque ?? 'F',
          lancamento_estoque: estrutura.lancamentoEstoque ?? 'A',
        })
        .onConflict((oc) => oc.columns(['produto_pai_id', 'componente_id']).doUpdateSet({ quantidade: componente.quantidade ?? 1 }))
        .execute();
    }
  }
}

async function syncSaldos(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  produtos: BlingProduto[],
) {
  const ids = produtos.map((p) => p.id);
  for (let i = 0; i < ids.length; i += LOTE_SALDOS) {
    const lote = ids.slice(i, i + LOTE_SALDOS);
    const saldos = await client.data<BlingSaldo[]>('/estoques/saldos', {
      query: { 'idsProdutos[]': lote },
    });
    for (const saldo of saldos ?? []) {
      await ctx.db
        .updateTable('produtos')
        .set({
          saldo_fisico: saldo.saldoFisicoTotal ?? 0,
          saldo_virtual: saldo.saldoVirtualTotal ?? 0,
          atualizado_em: new Date(),
        })
        .where('empresa_id', '=', empresaId)
        .where('id_bling', '=', saldo.produto.id)
        .execute();
    }
  }
}

/**
 * Mapeia anúncios do Mercado Livre (vinculados no Bling) ao SKU do produto.
 * Listagem traz o MLB em anuncioLoja.id; o detalhe traz produto.id (Bling).
 */
async function syncAnuncios(ctx: WorkerContext, client: BlingClient, empresaId: string) {
  let pagina = 1;
  for (;;) {
    const anuncios = await client.data<BlingAnuncioList[]>('/anuncios', {
      query: { tipoIntegracao: 'MercadoLivre', pagina, limite: PAGINA },
    });
    const lote = Array.isArray(anuncios) ? anuncios : [];
    if (!lote.length) break;

    for (const anuncio of lote) {
      const mlbId = anuncio.anuncioLoja?.id;
      if (!mlbId) continue;
      let produtoBlingId: number | undefined;
      try {
        const detalhe = await client.data<BlingAnuncioDetalhe>(`/anuncios/${anuncio.id}`);
        produtoBlingId = detalhe?.produto?.id;
      } catch {
        // anúncio sem detalhe disponível: mantém apenas o MLB
      }
      if (!produtoBlingId) continue;

      const produto = await ctx.db
        .selectFrom('produtos')
        .select(['id', 'codigo'])
        .where('empresa_id', '=', empresaId)
        .where('id_bling', '=', produtoBlingId)
        .executeTakeFirst();
      if (!produto) continue;

      await ctx.db
        .insertInto('mlb_sku_map')
        .values({
          empresa_id: empresaId,
          mlb_id: mlbId,
          sku: produto.codigo,
          produto_id: produto.id,
          tipo_integracao: 'MercadoLivre',
          atualizado_em: new Date(),
        })
        .onConflict((oc) =>
          oc.columns(['mlb_id', 'sku']).doUpdateSet({ produto_id: produto.id, atualizado_em: new Date() }),
        )
        .execute();
    }

    if (lote.length < PAGINA) break;
    pagina += 1;
    if (pagina > 100) break;
  }
}
