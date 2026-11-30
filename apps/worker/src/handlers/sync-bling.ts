import type { WorkerContext } from '../context.js';
import { sql } from '@wms/db';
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
  categoria?: { id: number };
  tributacao?: { ncm?: string };
  estoque?: {
    minimo?: number;
    maximo?: number;
    localizacao?: string;
    saldoVirtualTotal?: number;
  };
  /** Midias do produto: a listagem traz `imagemURL` (primeira foto). */
  midia?: {
    imagens?: {
      externas?: { link: string }[];
      internas?: { link: string; linkMiniatura?: string; ordem?: number }[];
    };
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
  job: { data?: { empresaId?: string; integracaoId?: string } },
) {
  const empresaId = job.data?.empresaId;
  if (!empresaId) throw new Error('Sync Bling exige empresaId.');
  const integracaoId = job.data?.integracaoId;
  const logId = await abrirLog(ctx, empresaId, 'tudo', integracaoId);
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
    if (!auth) throw new Error('Integração Bling não conectada para esta empresa.');
    const client = new BlingClient(
      ctx.db,
      auth,
      auth.clientSecret,
      ctx.env.CREDENTIALS_ENCRYPTION_KEY,
      ctx.env.BLING_ORCAMENTO_DIARIO,
    );

    await syncDepositos(ctx, client, empresaId, contadores, registrarErro, integracaoId);
    ctx.log.info({ empresaId, integracaoId }, 'Sync Bling: depósitos concluído');
    const produtos = await syncProdutos(
      ctx,
      client,
      empresaId,
      contadores,
      registrarErro,
      integracaoId,
    );
    ctx.log.info({ empresaId, integracaoId, produtos: produtos.length }, 'Sync Bling: produtos concluído');
    await syncEstruturas(ctx, client, empresaId, produtos, contadores, registrarErro, integracaoId);
    ctx.log.info({ empresaId, integracaoId, kits: contadores.kits }, 'Sync Bling: estruturas concluído');
    await syncSaldos(ctx, client, empresaId, produtos, contadores, registrarErro, integracaoId);
    ctx.log.info({ empresaId, integracaoId, saldos: contadores.saldos }, 'Sync Bling: saldos concluído');
    await syncAnuncios(ctx, client, empresaId, contadores, registrarErro, integracaoId);
    ctx.log.info({ empresaId, integracaoId, anuncios: contadores.anuncios }, 'Sync Bling: anúncios concluído');

    await fecharLog(ctx, logId, contadores.erros > 0 ? 'erro' : 'concluido', {
      encontrados: produtos.length,
      sincronizados: contadores.produtos,
      erros: contadores.erros,
      erro: contadores.erros > 0 ? `${contadores.erros} erro(s) durante a sincronização.` : undefined,
      detalhes: {
        integracao_id: integracaoId ?? null,
        depositos: contadores.depositos,
        produtos: contadores.produtos,
        kits_com_composicao: contadores.kits,
        componentes: contadores.componentes,
        saldos_atualizados: contadores.saldos,
        anuncios_mlb: contadores.anuncios,
        requisicoes_bling: client.requisicoesUsadas,
        limite_requisicoes: client.limiteDiario,
        amostras_erro: contadores.amostrasErro,
        duracao_ms: Date.now() - inicio,
      },
    });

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
        duracao_ms: Date.now() - inicio,
      },
    });
    ctx.log.error({ empresaId, error: mensagem }, 'Sync Bling falhou');
    throw error;
  }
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
    registrarErro(`depósitos: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Imagens do produto, na ordem do Bling.
 *
 * A LISTAGEM traz `imagemURL` (a primeira foto). O DETALHE traz `midia.imagens`
 * com todas as fotos — internas (hospedadas no Bling, com miniatura) e externas
 * (link do vendedor). As duas fontes são combinadas aqui.
 */
function imagensDoProduto(produto: BlingProduto): { url: string; miniatura: string | null; ordem: number; tipo: string; principal: boolean }[] {
  const resultado: { url: string; miniatura: string | null; ordem: number; tipo: string; principal: boolean }[] = [];
  const vistas = new Set<string>();

  // Fotos do detalhe (completas).
  const imagens = produto.midia?.imagens;
  if (imagens) {
    const internas = (imagens.internas ?? [])
      .slice()
      .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
    internas.forEach((img, indice) => {
      const url = img.link?.trim();
      if (!url || vistas.has(url)) return;
      vistas.add(url);
      resultado.push({
        url,
        miniatura: img.linkMiniatura?.trim() ?? null,
        ordem: img.ordem ?? indice,
        tipo: 'interna',
        principal: indice === 0,
      });
    });
    (imagens.externas ?? []).forEach((img, indice) => {
      const url = img.link?.trim();
      if (!url || vistas.has(url)) return;
      vistas.add(url);
      resultado.push({ url, miniatura: null, ordem: 1000 + indice, tipo: 'externa', principal: false });
    });
  }

  // Foto da listagem (só ela). Entra como principal se não houver nenhuma.
  const daListagem = produto.imagemURL?.trim();
  if (daListagem && !vistas.has(daListagem)) {
    resultado.unshift({
      url: daListagem,
      miniatura: null,
      ordem: -1,
      tipo: 'interna',
      principal: resultado.length === 0,
    });
  }

  return resultado;
}

/**
 * Localização do produto no Bling.
 *
 * A API traz em `estoque.localizacao` (ex.: "14A"). Vem no formato do Bling,
 * que é uma referência de posição — o WMS guarda como está e deixa a
 * organização do deposito para o operador.
 */
function localizacaoDoProduto(produto: BlingProduto): string | null {
  const loc = produto.estoque?.localizacao?.trim();
  return loc ? loc : null;
}

/**
 * Grava as imagens (todas, não só a principal) e a localização do Bling nas
 * tabelas próprias.
 *
 * As imagens vêm de produto_imagens (o Bling tem várias por produto). A
 * localização do Bling entra em produto_localizacoes como posição importada,
 * mas SÓ se o produto ainda não tiver uma posição cadastrada no WMS — quem
 * cadastrou a mão manda no estoque.
 */
async function gravarImagensELocalizacoes(
  ctx: WorkerContext,
  empresaId: string,
  integracaoId: string | undefined,
  lote: BlingProduto[],
  valores: { _imagens: ReturnType<typeof imagensDoProduto>; _localizacao: string | null }[],
): Promise<void> {
  // Produtos do lote, para descobrir o id interno (o insert pode ter criado).
  const ids = await ctx.db
    .selectFrom('produtos')
    .select(['id', 'id_bling'])
    .where('empresa_id', '=', empresaId)
    .where('integracao_id', '=', integracaoId ?? null)
    .where(
      'id_bling',
      'in',
      lote.map((p) => p.id),
    )
    .execute();
  const idPorBling = new Map(ids.map((p) => [p.id_bling, p.id]));

  for (let i = 0; i < lote.length; i++) {
    const produto = lote[i]!;
    const produtoId = idPorBling.get(produto.id);
    if (!produtoId) continue;

    // --- Imagens ---
    const imagens = valores[i]!._imagens;
    if (imagens.length) {
      await ctx.db
        .insertInto('produto_imagens')
        .values(
          imagens.map((img) => ({
            empresa_id: empresaId,
            produto_id: produtoId,
            integracao_id: integracaoId ?? null,
            url: img.url,
            url_miniatura: img.miniatura,
            ordem: img.ordem,
            tipo: img.tipo,
            principal: img.principal,
          })),
        )
        .onConflict((oc) =>
          oc.columns(['produto_id', 'url']).doUpdateSet((eb) => ({
            url_miniatura: eb.ref('excluded.url_miniatura'),
            ordem: eb.ref('excluded.ordem'),
            tipo: eb.ref('excluded.tipo'),
            principal: eb.ref('excluded.principal'),
          })),
        )
        .execute()
        .catch(() => undefined);
    }

    // --- Localização ---
    const localizacao = valores[i]!._localizacao;
    if (!localizacao) continue;

    // Se o WMS já tem alguma posição cadastrada para este produto, o Bling
    // não manda: quem cadastrou a mão manda no estoque.
    const existentes = await ctx.db
      .selectFrom('produto_localizacoes')
      .select(['id', 'origem', 'localizacao'])
      .where('produto_id', '=', produtoId)
      .execute();
    const jaTemDoWms = existentes.some((l) => l.origem === 'wms');
    if (jaTemDoWms) continue;

    const jaTemMesma = existentes.some((l) => l.localizacao === localizacao);
    if (jaTemMesma) {
      // Atualiza a quantidade da posição importada.
      await ctx.db
        .updateTable('produto_localizacoes')
        .set({ atualizado_em: new Date() })
        .where('produto_id', '=', produtoId)
        .where('localizacao', '=', localizacao)
        .execute()
        .catch(() => undefined);
      continue;
    }

    await ctx.db
      .insertInto('produto_localizacoes')
      .values({
        empresa_id: empresaId,
        produto_id: produtoId,
        integracao_id: integracaoId ?? null,
        localizacao,
        quantidade: 0,
        quantidade_reservada: 0,
        principal: true,
        origem: 'bling',
      })
      .onConflict((oc) =>
        oc.columns(['produto_id', 'deposito_id', 'localizacao']).doUpdateSet({
          atualizado_em: new Date(),
        }),
      )
      .execute()
      .catch(() => undefined);
  }
}

async function syncProdutos(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  contadores: Contadores,
  registrarErro: (m: string) => void,
  integracaoId?: string,
): Promise<BlingProduto[]> {
  const produtos: BlingProduto[] = [];
  let pagina = 1;
  for (;;) {
    let lote: BlingProduto[] = [];
    try {
      const page = await client.data<BlingProduto[]>('/produtos', {
        query: { pagina, limite: PAGINA, criterio: 5 },
      });
      lote = Array.isArray(page) ? page : [];
    } catch (error) {
      registrarErro(`produtos (página ${pagina}): ${error instanceof Error ? error.message : String(error)}`);
      break;
    }
    produtos.push(...lote);
    if (lote.length < PAGINA) break;
    pagina += 1;
    if (pagina > 200) break; // limite defensivo
  }

  // Grava em lote: um SELECT + INSERT por produto fazia ~12 mil queries em 6 mil
  // itens. O upsert em lote resolve a performance e cobre o mesmo resultado.
  const LOTE_GRAVACAO = 200;
  for (let inicio = 0; inicio < produtos.length; inicio += LOTE_GRAVACAO) {
    const lote = produtos.slice(inicio, inicio + LOTE_GRAVACAO);
    const valores = lote.map((produto) => {
      const codigo = produto.codigo?.trim() || `BLING-${produto.id}`;
      const imagens = imagensDoProduto(produto);
      return {
        empresa_id: empresaId,
        integracao_id: integracaoId ?? null,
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
        // Foto principal: a primeira do Bling.
        imagem_url: imagens[0]?.url ?? null,
        descricao_curta: produto.descricaoCurta ?? null,
        descricao_complementar: produto.descricaoComplementar ?? null,
        // Primeira localização vinda do Bling. O WMS é a fonte da verdade: se
        // já houver uma localização definida aqui, ela não é sobrescrita.
        localizacao_wms: localizacaoDoProduto(produto),
        estoque_minimo: produto.estoque?.minimo ?? 0,
        estoque_maximo: produto.estoque?.maximo ?? 0,
        atualizado_em: new Date(),
        // Guarda para a gravação das imagens (fora do insert do produto).
        _imagens: imagens,
        _localizacao: localizacaoDoProduto(produto),
      };
    });
    try {
      await ctx.db
        .insertInto('produtos')
        .values(valores.map(({ _imagens, _localizacao, ...linha }) => linha))
        .onConflict((oc) =>
          oc.columns(['empresa_id', 'integracao_id', 'id_bling']).doUpdateSet((eb) => ({
            codigo: eb.ref('excluded.codigo'),
            nome: eb.ref('excluded.nome'),
            tipo: eb.ref('excluded.tipo'),
            situacao: eb.ref('excluded.situacao'),
            formato: eb.ref('excluded.formato'),
            unidade: eb.ref('excluded.unidade'),
            gtin: eb.ref('excluded.gtin'),
            preco: eb.ref('excluded.preco'),
            preco_custo: eb.ref('excluded.preco_custo'),
            ncm: eb.ref('excluded.ncm'),
            categoria_id: eb.ref('excluded.categoria_id'),
            // A foto do Bling só entra se ainda não houver uma no WMS: uma foto
            // trocada manualmente não deve ser perdida na sincronização.
            imagem_url: sql<string | null>`coalesce(${sql.ref('produtos.imagem_url')}, ${sql.ref('excluded.imagem_url')})`,
            descricao_curta: eb.ref('excluded.descricao_curta'),
            descricao_complementar: eb.ref('excluded.descricao_complementar'),
            // A localização no WMS é a fonte da verdade: a do Bling é só o ponto
            // de partida. Se já houver uma location definida manualmente, ela
            // NÃO pode ser sobrescrita a cada sincronização.
            localizacao_wms: sql<string | null>`coalesce(${sql.ref('produtos.localizacao_wms')}, ${sql.ref('excluded.localizacao_wms')})`,
            estoque_minimo: eb.ref('excluded.estoque_minimo'),
            estoque_maximo: eb.ref('excluded.estoque_maximo'),
            atualizado_em: eb.ref('excluded.atualizado_em'),
          })),
        )
        .execute();
      contadores.produtos += lote.length;
      await gravarImagensELocalizacoes(ctx, empresaId, integracaoId, lote, valores);
    } catch (error) {
      // Um lote inteiro falhou: registra o erro e refaz item a item para isolar
      // o produto problemático em vez de perder todos os outros.
      const mensagem = error instanceof Error ? error.message : String(error);
      registrarErro(`lote de produtos (${lote.length} itens): ${mensagem}`);
      for (const produto of lote) {
        try {
          const codigo = produto.codigo?.trim() || `BLING-${produto.id}`;
          const existente = await ctx.db
            .selectFrom('produtos')
            .select('id')
            .where('empresa_id', '=', empresaId)
            .where('id_bling', '=', produto.id)
            .where('integracao_id', '=', integracaoId ?? null)
            .executeTakeFirst();
          const linha = {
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
            imagem_url: imagensDoProduto(produto)[0]?.url ?? null,
            descricao_curta: produto.descricaoCurta ?? null,
            descricao_complementar: produto.descricaoComplementar ?? null,
            localizacao_wms: produto.estoque?.localizacao?.trim() || null,
            estoque_minimo: produto.estoque?.minimo ?? 0,
            estoque_maximo: produto.estoque?.maximo ?? 0,
            atualizado_em: new Date(),
          };
          if (existente) {
            await ctx.db.updateTable('produtos').set(linha).where('id', '=', existente.id).execute();
          } else {
            await ctx.db
              .insertInto('produtos')
              .values({ empresa_id: empresaId, integracao_id: integracaoId ?? null, ...linha })
              .execute();
          }
          contadores.produtos += 1;
        } catch (errorIndividual) {
          registrarErro(
            `produto ${produto.id}: ${errorIndividual instanceof Error ? errorIndividual.message : String(errorIndividual)}`,
          );
        }
      }
    }
  }
  return produtos;
}

async function syncEstruturas(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  produtos: BlingProduto[],
  contadores: Contadores,
  registrarErro: (m: string) => void,
  integracaoId?: string,
) {
  const kits = produtos.filter((p) => p.formato === 'E');
  for (const kit of kits) {
    let estrutura: BlingEstrutura | null = null;
    try {
      estrutura = await client.data<BlingEstrutura>(`/produtos/estruturas/${kit.id}`);
    } catch (error) {
      if (isBlingApiError(error) && error.statusCode === 404) continue;
      registrarErro(`estrutura ${kit.id}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!estrutura?.componentes?.length) continue;

    try {
      const pai = await ctx.db
        .selectFrom('produtos')
        .select('id')
        .where('empresa_id', '=', empresaId)
        .where('id_bling', '=', kit.id)
            .where('integracao_id', '=', integracaoId ?? null)
        .executeTakeFirst();
      if (!pai) continue;

      await ctx.db.deleteFrom('produto_composicoes').where('produto_pai_id', '=', pai.id).execute();

      // Produto com composição é separado item a item no coletor.
      await ctx.db
        .updateTable('produtos')
        .set({ modo_separacao: 'kit', atualizado_em: new Date() })
        .where('id', '=', pai.id)
        .execute();

      let componentesDoKit = 0;
      for (const componente of estrutura.componentes) {
        const componenteId = componente.produto?.id;
        if (!componenteId) continue;
        const filho = await ctx.db
          .selectFrom('produtos')
          .select('id')
          .where('empresa_id', '=', empresaId)
          .where('id_bling', '=', componenteId)
            .where('integracao_id', '=', integracaoId ?? null)
          .executeTakeFirst();
        if (!filho) continue; // componente ainda não sincronizado
        await ctx.db
          .insertInto('produto_composicoes')
          .values({
            produto_pai_id: pai.id,
            componente_id: filho.id,
            quantidade: componente.quantidade ?? 1,
            tipo_estoque: estrutura.tipoEstoque ?? 'F',
            lancamento_estoque: estrutura.lancamentoEstoque ?? 'A',
          })
          .onConflict((oc) =>
            oc
              .columns(['produto_pai_id', 'componente_id'])
              .doUpdateSet({ quantidade: componente.quantidade ?? 1 }),
          )
          .execute();
        componentesDoKit += 1;
      }
      contadores.kits += 1;
      contadores.componentes += componentesDoKit;
    } catch (error) {
      registrarErro(`composição ${kit.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function syncSaldos(
  ctx: WorkerContext,
  client: BlingClient,
  empresaId: string,
  produtos: BlingProduto[],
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
  if (!lojas.length) {
    registrarErro(
      'anúncios: nenhuma loja (canal de venda) da integração Mercado Livre encontrada no Bling.',
    );
    return;
  }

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
          const detalhe = await client.data<BlingAnuncioDetalhe>(`/anuncios/${anuncio.id}`);
          produtoBlingId = detalhe?.produto?.id;
        } catch (error) {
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
              oc.columns(['mlb_id', 'sku']).doUpdateSet({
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
