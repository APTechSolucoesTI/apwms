import type { DB } from '@wms/db';
import { sql, type NotNull, type Transaction } from 'kysely';
import type { WorkerContext } from '../context.js';
import { BlingApiError, isBlingApiError, type BlingClient } from '../integrations/bling-client.js';

type EstruturaBling = {
  tipoEstoque: 'F' | 'V';
  lancamentoEstoque: '' | 'A' | 'M' | 'P';
  componentes: { produto: { id: number }; quantidade: number }[];
};

export type BlingProduto = {
  id: number;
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
  fornecedor?: { precoCusto?: number };
  tributacao?: { ncm?: string };
  estoque?: { minimo?: number; maximo?: number; localizacao?: string };
  midia?: {
    imagens?: {
      externas?: { link: string }[];
      internas?: { link: string; linkMiniatura?: string; ordem?: number }[];
    };
  };
  estrutura?: EstruturaBling;
};

type SelecaoProdutosBling = {
  produtoBlingId?: number;
  dataAlteracaoInicial?: string;
  dataAlteracaoFinal?: string;
  cargaDesde?: Date;
  enfileirarFotos?: (produtoId: string) => Promise<unknown>;
};

type BlingCatalogo = Pick<BlingClient, 'data'>;
type ContadoresCatalogo = { produtos: number; kits: number; componentes: number };
type Imagem = { url: string; miniatura: string | null; ordem: number; tipo: 'interna' | 'externa' };

const PAGINA_PRODUTOS = 100;

function urlImagem(link?: string): string | undefined {
  const valor = link?.trim();
  if (!valor) return;
  try {
    const { protocol } = new URL(valor);
    if (protocol === 'https:' || protocol === 'http:') return valor;
  } catch {
    // Um link inválido não impede a importação das demais fotos.
  }
}

function imagensDoProduto(produto: BlingProduto): Imagem[] {
  const imagens = produto.midia?.imagens;
  const internas = [...(imagens?.internas ?? [])].sort(
    (a, b) => (a.ordem ?? Infinity) - (b.ordem ?? Infinity),
  );
  const porUrl = new Map<string, Omit<Imagem, 'ordem'>>();

  for (const foto of internas) {
    const url = urlImagem(foto.link);
    if (url && !porUrl.has(url)) {
      porUrl.set(url, { url, miniatura: urlImagem(foto.linkMiniatura) ?? null, tipo: 'interna' });
    }
  }
  for (const foto of imagens?.externas ?? []) {
    const url = urlImagem(foto.link);
    if (url && !porUrl.has(url)) porUrl.set(url, { url, miniatura: null, tipo: 'externa' });
  }

  const capa = urlImagem(produto.imagemURL);
  if (capa && !porUrl.has(capa)) porUrl.set(capa, { url: capa, miniatura: null, tipo: 'interna' });
  const ordenadas = [...porUrl.values()];
  const indiceCapa = ordenadas.findIndex((imagem) => imagem.url === capa);
  if (indiceCapa > 0) ordenadas.unshift(...ordenadas.splice(indiceCapa, 1));
  return ordenadas.map((imagem, ordem) => ({ ...imagem, ordem }));
}

async function gravarGaleria(
  trx: Transaction<DB>,
  empresaId: string,
  integracaoId: string,
  produtoId: string,
  imagens: Imagem[],
  galeriaCompleta: boolean,
): Promise<void> {
  if (imagens.length > 0) {
    await trx
      .insertInto('produto_imagens')
      .values(
        imagens.map((imagem) => ({
          empresa_id: empresaId,
          produto_id: produtoId,
          integracao_id: integracaoId,
          url: imagem.url,
          url_miniatura: imagem.miniatura,
          ordem: imagem.ordem,
          tipo: imagem.tipo,
          principal: imagem.ordem === 0,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['produto_id', 'url']).doUpdateSet((eb) => ({
          url_miniatura: galeriaCompleta
            ? eb.ref('excluded.url_miniatura')
            : eb.ref('produto_imagens.url_miniatura'),
          ordem: eb.ref('excluded.ordem'),
          tipo: eb.ref('excluded.tipo'),
          principal: eb.ref('excluded.principal'),
        })),
      )
      .execute();
  }

  if (!galeriaCompleta) {
    const capa = imagens[0];
    if (capa) {
      await trx
        .updateTable('produto_imagens')
        .set({ principal: false })
        .where('empresa_id', '=', empresaId)
        .where('produto_id', '=', produtoId)
        .where('integracao_id', '=', integracaoId)
        .where('url', '!=', capa.url)
        .where('principal', '=', true)
        .execute();
    }
    return;
  }

  let antigas = trx
    .deleteFrom('produto_imagens')
    .where('empresa_id', '=', empresaId)
    .where('produto_id', '=', produtoId)
    .where('integracao_id', '=', integracaoId);
  if (imagens.length)
    antigas = antigas.where(
      'url',
      'not in',
      imagens.map(({ url }) => url),
    );
  await antigas.execute();
}

async function gravarLocalizacaoInicial(
  trx: Transaction<DB>,
  empresaId: string,
  integracaoId: string,
  produto: { id: string; localizacao_wms: string | null },
  localizacao: string,
): Promise<void> {
  // A referência do Bling só inicializa uma posição, depois o WMS é a fonte operacional.
  if (produto.localizacao_wms && produto.localizacao_wms !== localizacao) return;

  const existente = await trx
    .selectFrom('produto_localizacoes')
    .select('id')
    .where('empresa_id', '=', empresaId)
    .where('produto_id', '=', produto.id)
    .executeTakeFirst();
  if (existente) return;

  const criada = await trx
    .insertInto('produto_localizacoes')
    .values({
      empresa_id: empresaId,
      produto_id: produto.id,
      integracao_id: integracaoId,
      localizacao,
      principal: true,
      origem: 'bling',
    })
    // O índice de posição usa coalesce(deposito_id, UUID nulo).
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!criada) return;
  await trx
    .updateTable('produtos')
    .set({ localizacao_wms: localizacao })
    .where('id', '=', produto.id)
    .execute();
}

async function gravarProduto(
  ctx: Pick<WorkerContext, 'db'>,
  empresaId: string,
  integracaoId: string,
  detalhe: BlingProduto,
  resumo?: BlingProduto,
  enfileirarFotos?: SelecaoProdutosBling['enfileirarFotos'],
): Promise<void> {
  const imagemCapa = detalhe.imagemURL ?? resumo?.imagemURL;
  const imagens = imagensDoProduto({ ...detalhe, imagemURL: imagemCapa });
  const midia = detalhe.midia?.imagens;
  const galeriaInformada = Array.isArray(midia?.internas) || Array.isArray(midia?.externas);
  const estoque = detalhe.estoque;
  const precoCusto = detalhe.fornecedor?.precoCusto ?? detalhe.precoCusto ?? resumo?.precoCusto;
  const localizacao = estoque?.localizacao?.trim();

  const produtoId = await ctx.db.transaction().execute(async (trx) => {
    const principal = imagens[0]?.url ?? null;
    const produto = await trx
      .insertInto('produtos')
      .values({
        empresa_id: empresaId,
        integracao_id: integracaoId,
        id_bling: detalhe.id,
        codigo: detalhe.codigo?.trim() || `BLING-${detalhe.id}`,
        nome: detalhe.nome,
        tipo: detalhe.tipo,
        situacao: detalhe.situacao,
        formato: detalhe.formato,
        unidade: detalhe.unidade?.trim() || null,
        gtin: detalhe.gtin?.trim() || null,
        preco: detalhe.preco ?? resumo?.preco ?? null,
        preco_custo: precoCusto ?? null,
        ncm: detalhe.tributacao?.ncm ?? null,
        categoria_id: detalhe.categoria?.id ?? null,
        imagem_url: principal,
        descricao_curta: detalhe.descricaoCurta ?? null,
        descricao_complementar: detalhe.descricaoComplementar ?? null,
        estoque_minimo: estoque?.minimo ?? 0,
        estoque_maximo: estoque?.maximo ?? 0,
        sincronizado_catalogo_em: sql<Date>`clock_timestamp()`,
        atualizado_em: new Date(),
      })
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
          preco_custo: sql<
            number | null
          >`coalesce(${eb.ref('excluded.preco_custo')}, ${eb.ref('produtos.preco_custo')})`,
          ncm: eb.ref('excluded.ncm'),
          categoria_id: eb.ref('excluded.categoria_id'),
          imagem_url:
            galeriaInformada && !principal
              ? eb.ref('excluded.imagem_url')
              : principal
                ? sql<string | null>`case when ${eb.ref('produtos.imagem_url')} like '/api/storage/produtos/%'
                    then ${eb.ref('produtos.imagem_url')} else ${eb.ref('excluded.imagem_url')} end`
                : eb.ref('produtos.imagem_url'),
          descricao_curta: eb.ref('excluded.descricao_curta'),
          descricao_complementar: eb.ref('excluded.descricao_complementar'),
          estoque_minimo:
            estoque?.minimo == null
              ? eb.ref('produtos.estoque_minimo')
              : eb.ref('excluded.estoque_minimo'),
          estoque_maximo:
            estoque?.maximo == null
              ? eb.ref('produtos.estoque_maximo')
              : eb.ref('excluded.estoque_maximo'),
          atualizado_em: eb.ref('excluded.atualizado_em'),
          sincronizado_catalogo_em: eb.ref('excluded.sincronizado_catalogo_em'),
        })),
      )
      .returning(['id', 'localizacao_bling', 'localizacao_wms'])
      .executeTakeFirstOrThrow();

    if (galeriaInformada || imagens.length) {
      await gravarGaleria(trx, empresaId, integracaoId, produto.id, imagens, galeriaInformada);
    }
    if (localizacao && produto.localizacao_bling === null) {
      await trx
        .updateTable('produtos')
        .set({ localizacao_bling: localizacao })
        .where('id', '=', produto.id)
        .execute();
      await gravarLocalizacaoInicial(trx, empresaId, integracaoId, produto, localizacao);
    }
    return produto.id;
  });
  if (imagens.length) await enfileirarFotos?.(produtoId);
}

async function obterDetalhe(client: BlingCatalogo, id: number): Promise<BlingProduto> {
  const detalhe = await client.data<BlingProduto>(`/produtos/${id}`);
  if (
    detalhe?.id !== id ||
    !detalhe.nome ||
    !detalhe.tipo ||
    !detalhe.situacao ||
    !detalhe.formato
  ) {
    throw new BlingApiError(502, 'Dados incompletos no detalhe de produto');
  }
  return detalhe;
}

function erroDadosDoProduto(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^(22|23)/.test(error.code)
  );
}

export async function syncProdutos(
  ctx: Pick<WorkerContext, 'db'>,
  client: BlingCatalogo,
  empresaId: string,
  contadores: ContadoresCatalogo,
  registrarErro: (mensagem: string) => void,
  integracaoId: string,
  selecao: SelecaoProdutosBling = {},
): Promise<BlingProduto[]> {
  if (selecao.produtoBlingId !== undefined) {
    const detalhe = await obterDetalhe(client, selecao.produtoBlingId);
    await gravarProduto(ctx, empresaId, integracaoId, detalhe, undefined, selecao.enfileirarFotos);
    contadores.produtos += 1;
    return [detalhe];
  }

  const produtos: BlingProduto[] = [];
  const idsVisitados = new Set<number>();
  for (let pagina = 1; ; pagina += 1) {
    const resumos = await client.data<BlingProduto[]>('/produtos', {
      query: {
        pagina,
        limite: PAGINA_PRODUTOS,
        criterio: 5,
        dataAlteracaoInicial: selecao.dataAlteracaoInicial,
        dataAlteracaoFinal: selecao.dataAlteracaoFinal,
      },
    });
    if (!Array.isArray(resumos) || resumos.some(({ id }) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new BlingApiError(502, 'Resposta inválida na lista de produtos');
    }
    const visitadosAntesDaPagina = idsVisitados.size;
    const concluidos = selecao.cargaDesde && resumos.length
      ? await ctx.db.selectFrom('produtos')
        .select(['id', 'id_bling', 'nome', 'tipo', 'situacao', 'formato'])
        .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
        .where('id_bling', 'in', resumos.map(({ id }) => id))
        .where('sincronizado_catalogo_em', '>=', selecao.cargaDesde).execute()
      : [];
    const porId = new Map(concluidos.map((produto) => [Number(produto.id_bling), produto]));
    for (const resumo of resumos) {
      if (idsVisitados.has(resumo.id)) continue;
      idsVisitados.add(resumo.id);
      const persistido = porId.get(resumo.id);
      if (persistido) {
        await selecao.enfileirarFotos?.(persistido.id);
        produtos.push({ ...persistido, id: resumo.id });
        contadores.produtos += 1;
        continue;
      }
      try {
        const detalhe = await obterDetalhe(client, resumo.id);
        await gravarProduto(ctx, empresaId, integracaoId, detalhe, resumo, selecao.enfileirarFotos);
        produtos.push(detalhe);
        contadores.produtos += 1;
      } catch (error) {
        if (!erroDadosDoProduto(error) && !(isBlingApiError(error) && error.statusCode === 404))
          throw error;
        registrarErro(
          `produto ${resumo.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (resumos.length < PAGINA_PRODUTOS) return produtos;
    if (idsVisitados.size === visitadosAntesDaPagina) {
      throw new BlingApiError(502, 'A paginação da lista de produtos não avançou');
    }
  }
}

export async function syncEstruturas(
  ctx: Pick<WorkerContext, 'db'>,
  client: BlingCatalogo,
  empresaId: string,
  produtos: BlingProduto[],
  contadores: ContadoresCatalogo,
  registrarErro: (mensagem: string) => void,
  integracaoId: string,
  cargaDesde?: Date,
): Promise<void> {
  const kits = produtos.filter(({ formato }) => formato === 'E');
  for (const kit of kits) {
    if (cargaDesde) {
      const concluida = await ctx.db.selectFrom('produtos').select('id')
        .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
        .where('id_bling', '=', kit.id)
        .where('sincronizado_estrutura_em', '>=', cargaDesde).executeTakeFirst();
      if (concluida) {
        contadores.kits += 1;
        continue;
      }
    }
    let estrutura: EstruturaBling;
    try {
      estrutura =
        kit.estrutura ?? (await client.data<EstruturaBling>(`/produtos/estruturas/${kit.id}`));
    } catch (error) {
      if (!isBlingApiError(error) || error.statusCode !== 404) throw error;
      registrarErro(`estrutura ${kit.id}: ${error.message}`);
      continue;
    }
    if (
      !Array.isArray(estrutura?.componentes) ||
      !['F', 'V'].includes(estrutura.tipoEstoque) ||
      !['', 'A', 'M', 'P'].includes(estrutura.lancamentoEstoque)
    ) {
      registrarErro(`estrutura ${kit.id}: resposta incompleta do Bling`);
      continue;
    }
    const componentes = new Map<number, number>();
    const componenteInvalido = estrutura.componentes.some((componente) => {
      const id = componente?.produto?.id;
      const quantidade = componente?.quantidade;
      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        id === kit.id ||
        !Number.isFinite(quantidade) ||
        quantidade <= 0
      ) {
        return true;
      }
      componentes.set(id, (componentes.get(id) ?? 0) + quantidade);
      return false;
    });
    if (componenteInvalido) {
      registrarErro(`estrutura ${kit.id}: componente sem identificação ou quantidade válida`);
      continue;
    }
    const gravada = await ctx.db.transaction().execute(async (trx) => {
      const catalogo = trx
        .selectFrom('produtos')
        .select(['id', 'id_bling'])
        .where('empresa_id', '=', empresaId)
        .where('integracao_id', '=', integracaoId);
      const pai = await catalogo.where('id_bling', '=', kit.id).forUpdate().executeTakeFirst();
      if (!pai) return false;
      const filhos = componentes.size
        ? await catalogo
            .where('id_bling', 'in', [...componentes.keys()])
            .$narrowType<{ id_bling: NotNull }>()
            .execute()
        : [];
      if (filhos.length !== componentes.size) return false;

      await trx.deleteFrom('produto_composicoes').where('produto_pai_id', '=', pai.id).execute();
      if (filhos.length) {
        await trx
          .insertInto('produto_composicoes')
          .values(
            filhos.map((filho) => ({
              produto_pai_id: pai.id,
              componente_id: filho.id,
              quantidade: componentes.get(filho.id_bling)!,
              tipo_estoque: estrutura.tipoEstoque,
              lancamento_estoque: estrutura.lancamentoEstoque,
            })),
          )
          .execute();
        if (estrutura.tipoEstoque === 'V') {
          await trx
            .updateTable('produtos')
            .set({ modo_separacao: 'kit', atualizado_em: new Date() })
            .where('id', '=', pai.id)
            .where('modo_separacao', '=', 'unidade')
            .execute();
        }
      }
      await trx.updateTable('produtos').set({ sincronizado_estrutura_em: sql<Date>`clock_timestamp()` })
        .where('id', '=', pai.id).execute();
      return true;
    });
    if (!gravada) {
      registrarErro(`estrutura ${kit.id}: produto ou componente ausente no catálogo da conexão`);
      continue;
    }
    contadores.kits += 1;
    contadores.componentes += componentes.size;
  }
}
