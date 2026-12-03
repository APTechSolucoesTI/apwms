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
  idProdutoPai?: number;
  nome: string;
  codigo?: string | null;
  preco?: number | null;
  precoCusto?: number | null;
  tipo: string;
  situacao: string;
  formato: string;
  descricaoCurta?: string | null;
  descricaoComplementar?: string | null;
  imagemURL?: string;
  unidade?: string;
  gtin?: string;
  categoria?: { id: number };
  fornecedor?: { precoCusto?: number | null } | null;
  tributacao?: { ncm?: string };
  estoque?: { minimo?: number; maximo?: number; localizacao?: string | null };
  midia?: {
    imagens?: {
      externas?: { link: string }[];
      internas?: { link: string; linkMiniatura?: string; ordem?: number; anexo?: { id: number } }[];
    };
  };
  estrutura?: EstruturaBling;
  variacoes?: BlingProduto[];
  variacao?: {
    nome?: string;
    ordem?: number;
    produtoPai?: { id?: number; cloneInfo?: boolean };
  };
};

type SelecaoProdutosBling = {
  produtoBlingId?: number;
  dataAlteracaoInicial?: string;
  dataAlteracaoFinal?: string;
  paginaIncremental?: {
    numero: number;
    limite: number;
    verificadoDepoisDe: Date;
    proxima: (pagina: number | null) => void;
  };
  cargaDesde?: Date;
  enfileirarFotos?: (produtoId: string) => Promise<unknown>;
};

type BlingCatalogo = Pick<BlingClient, 'data'>;
type ContadoresCatalogo = { produtos: number; kits: number; componentes: number };
type Imagem = {
  url: string;
  miniatura: string | null;
  ordem: number;
  tipo: 'interna' | 'externa';
  anexoId: number | null;
};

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

function idBlingValido(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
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
      const anexoId = foto.anexo?.id;
      porUrl.set(url, {
        url,
        miniatura: urlImagem(foto.linkMiniatura) ?? null,
        tipo: 'interna',
        anexoId: idBlingValido(anexoId) ? anexoId : null,
      });
    }
  }
  for (const foto of imagens?.externas ?? []) {
    const url = urlImagem(foto.link);
    if (url && !porUrl.has(url))
      porUrl.set(url, { url, miniatura: null, tipo: 'externa', anexoId: null });
  }

  const capa = urlImagem(produto.imagemURL);
  if (capa && !porUrl.has(capa)) {
    porUrl.set(capa, { url: capa, miniatura: null, tipo: 'interna', anexoId: null });
  }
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
): Promise<{ capa: string | null; pendente: boolean }> {
  const galeria = trx
    .selectFrom('produto_imagens')
    .where('empresa_id', '=', empresaId)
    .where('produto_id', '=', produtoId)
    .where('integracao_id', '=', integracaoId);
  const anexos = imagens.flatMap(({ anexoId }) => (anexoId === null ? [] : [anexoId]));
  const arquivos = anexos.length
    ? await galeria
        .select(['anexo_bling_id', 'url_armazenada'])
        .where('anexo_bling_id', 'in', anexos)
        .where('url_armazenada', 'is not', null)
        .execute()
    : [];
  const porAnexo = new Map(
    arquivos.map((arquivo) => [arquivo.anexo_bling_id, arquivo.url_armazenada]),
  );
  let gravadas: { url: string; url_armazenada: string | null; principal: boolean }[] = [];
  if (imagens.length > 0) {
    gravadas = await trx
      .insertInto('produto_imagens')
      .values(
        imagens.map((imagem) => ({
          empresa_id: empresaId,
          produto_id: produtoId,
          integracao_id: integracaoId,
          url: imagem.url,
          anexo_bling_id: imagem.anexoId,
          url_armazenada: porAnexo.get(imagem.anexoId) ?? null,
          url_miniatura: imagem.miniatura,
          ordem: imagem.ordem,
          tipo: imagem.tipo,
          principal: imagem.ordem === 0,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['produto_id', 'url']).doUpdateSet((eb) => ({
          integracao_id: eb.ref('excluded.integracao_id'),
          anexo_bling_id: sql<
            number | null
          >`coalesce(${eb.ref('excluded.anexo_bling_id')}, ${eb.ref('produto_imagens.anexo_bling_id')})`,
          url_armazenada: sql<string | null>`case
            when ${eb.ref('excluded.anexo_bling_id')} is not null
              and ${eb.ref('produto_imagens.anexo_bling_id')} is not null
              and ${eb.ref('excluded.anexo_bling_id')} <> ${eb.ref('produto_imagens.anexo_bling_id')}
            then ${eb.ref('excluded.url_armazenada')}
            else coalesce(${eb.ref('produto_imagens.url_armazenada')}, ${eb.ref('excluded.url_armazenada')})
            end`,
          url_miniatura: galeriaCompleta
            ? eb.ref('excluded.url_miniatura')
            : eb.ref('produto_imagens.url_miniatura'),
          ordem: eb.ref('excluded.ordem'),
          tipo: galeriaCompleta ? eb.ref('excluded.tipo') : eb.ref('produto_imagens.tipo'),
          principal: eb.ref('excluded.principal'),
        })),
      )
      .returning(['url', 'url_armazenada', 'principal'])
      .execute();
  }

  const capa = gravadas.find((imagem) => imagem.principal);
  if (!galeriaCompleta) {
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
  } else {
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
  return {
    capa: capa?.url_armazenada ?? capa?.url ?? null,
    pendente: gravadas.some((imagem) => imagem.url_armazenada === null),
  };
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

async function gravarCadastro(
  trx: Transaction<DB>,
  empresaId: string,
  integracaoId: string,
  detalhe: BlingProduto,
  resumo?: BlingProduto,
  idPaiConfirmado?: number,
): Promise<string | undefined> {
  const midia = detalhe.midia?.imagens;
  const galeriaInformada = Array.isArray(midia?.internas) || Array.isArray(midia?.externas);
  const imagemCapa = detalhe.imagemURL ?? (galeriaInformada ? undefined : resumo?.imagemURL);
  const imagens = imagensDoProduto({ ...detalhe, imagemURL: imagemCapa });
  const estoque = detalhe.estoque;
  const preco = detalhe.preco === undefined ? resumo?.preco : detalhe.preco;
  const custoPadrao = detalhe.fornecedor === null ? null : detalhe.fornecedor?.precoCusto;
  const precoCusto =
    custoPadrao === undefined ? (detalhe.precoCusto ?? resumo?.precoCusto) : custoPadrao;
  const codigo = detalhe.codigo === undefined ? resumo?.codigo : detalhe.codigo;
  const descricaoCurta =
    detalhe.descricaoCurta === undefined ? resumo?.descricaoCurta : detalhe.descricaoCurta;
  const localizacao = estoque?.localizacao?.trim() || null;
  const variacao = detalhe.variacao;
  const idPai =
    idPaiConfirmado ?? variacao?.produtoPai?.id ?? detalhe.idProdutoPai ?? resumo?.idProdutoPai;
  const semPai = detalhe.formato === 'V' || idPai === 0;
  const temPai = !semPai && idBlingValido(idPai) && idPai !== detalhe.id;
  const excluido = detalhe.situacao === 'E';
  const snapshot =
    localizacao && !excluido
      ? await trx
          .selectFrom('produtos')
          .select(['localizacao_bling', 'sincronizado_catalogo_em'])
          .where('empresa_id', '=', empresaId)
          .where('integracao_id', '=', integracaoId)
          .where('id_bling', '=', detalhe.id)
          .forUpdate()
          .executeTakeFirst()
      : undefined;
  const produto = await trx
    .insertInto('produtos')
    .values({
      empresa_id: empresaId,
      integracao_id: integracaoId,
      id_bling: detalhe.id,
      codigo: codigo?.trim() || `BLING-${detalhe.id}`,
      nome: detalhe.nome,
      tipo: detalhe.tipo,
      situacao: excluido ? 'I' : detalhe.situacao,
      excluido_bling_em: excluido ? sql<Date>`clock_timestamp()` : null,
      formato: detalhe.formato,
      id_bling_produto_pai: temPai ? idPai : null,
      nome_variacao_bling: temPai ? variacao?.nome : null,
      ordem_variacao_bling: temPai ? variacao?.ordem : null,
      herda_dados_pai_bling: temPai ? variacao?.produtoPai?.cloneInfo : null,
      unidade: detalhe.unidade?.trim() || null,
      gtin: detalhe.gtin?.trim() || null,
      preco,
      preco_custo: precoCusto,
      ncm: detalhe.tributacao?.ncm ?? null,
      categoria_id: detalhe.categoria?.id ?? null,
      descricao_curta: descricaoCurta,
      descricao_complementar: detalhe.descricaoComplementar,
      localizacao_bling: localizacao,
      modo_separacao:
        detalhe.formato === 'E' && detalhe.estrutura?.tipoEstoque === 'V' ? 'kit' : 'unidade',
      estoque_minimo: estoque?.minimo ?? 0,
      estoque_maximo: estoque?.maximo ?? 0,
      sincronizado_catalogo_em:
        idPaiConfirmado === undefined ? sql<Date>`clock_timestamp()` : undefined,
      atualizado_em: new Date(),
    })
    .onConflict((oc) =>
      oc.columns(['empresa_id', 'integracao_id', 'id_bling']).doUpdateSet((eb) => ({
        codigo: codigo === undefined ? undefined : eb.ref('excluded.codigo'),
        nome: eb.ref('excluded.nome'),
        tipo: eb.ref('excluded.tipo'),
        situacao: eb.ref('excluded.situacao'),
        excluido_bling_em: excluido
          ? sql<Date>`coalesce(${eb.ref('produtos.excluido_bling_em')}, ${eb.ref('excluded.excluido_bling_em')})`
          : eb.ref('excluded.excluido_bling_em'),
        formato: eb.ref('excluded.formato'),
        id_bling_produto_pai:
          temPai || semPai ? eb.ref('excluded.id_bling_produto_pai') : undefined,
        nome_variacao_bling:
          semPai || variacao?.nome !== undefined
            ? eb.ref('excluded.nome_variacao_bling')
            : undefined,
        ordem_variacao_bling:
          semPai || variacao?.ordem !== undefined
            ? eb.ref('excluded.ordem_variacao_bling')
            : undefined,
        herda_dados_pai_bling:
          semPai || variacao?.produtoPai?.cloneInfo !== undefined
            ? eb.ref('excluded.herda_dados_pai_bling')
            : undefined,
        unidade: detalhe.unidade === undefined ? undefined : eb.ref('excluded.unidade'),
        gtin: detalhe.gtin === undefined ? undefined : eb.ref('excluded.gtin'),
        preco: preco === undefined ? undefined : eb.ref('excluded.preco'),
        preco_custo: precoCusto === undefined ? undefined : eb.ref('excluded.preco_custo'),
        ncm: detalhe.tributacao === undefined ? undefined : eb.ref('excluded.ncm'),
        categoria_id: detalhe.categoria === undefined ? undefined : eb.ref('excluded.categoria_id'),
        descricao_curta:
          descricaoCurta === undefined ? undefined : eb.ref('excluded.descricao_curta'),
        descricao_complementar:
          detalhe.descricaoComplementar === undefined
            ? undefined
            : eb.ref('excluded.descricao_complementar'),
        localizacao_bling:
          estoque?.localizacao === undefined ? undefined : eb.ref('excluded.localizacao_bling'),
        estoque_minimo:
          estoque?.minimo == null
            ? eb.ref('produtos.estoque_minimo')
            : eb.ref('excluded.estoque_minimo'),
        estoque_maximo:
          estoque?.maximo == null
            ? eb.ref('produtos.estoque_maximo')
            : eb.ref('excluded.estoque_maximo'),
        atualizado_em: eb.ref('excluded.atualizado_em'),
        sincronizado_catalogo_em:
          idPaiConfirmado === undefined ? eb.ref('excluded.sincronizado_catalogo_em') : undefined,
      })),
    )
    .returning(['id', 'localizacao_wms'])
    .executeTakeFirstOrThrow();

  if (
    !excluido &&
    localizacao &&
    !snapshot?.localizacao_bling &&
    !snapshot?.sincronizado_catalogo_em
  ) {
    await gravarLocalizacaoInicial(trx, empresaId, integracaoId, produto, localizacao);
  }
  if (galeriaInformada || imagens.length) {
    const { capa, pendente } = await gravarGaleria(
      trx,
      empresaId,
      integracaoId,
      produto.id,
      imagens,
      galeriaInformada,
    );
    await trx
      .updateTable('produtos')
      .set({ imagem_url: capa })
      .where('id', '=', produto.id)
      .execute();
    if (pendente) return produto.id;
  }
}

async function gravarProduto(
  ctx: Pick<WorkerContext, 'db'>,
  empresaId: string,
  integracaoId: string,
  detalhe: BlingProduto,
  resumo?: BlingProduto,
  enfileirarFotos?: SelecaoProdutosBling['enfileirarFotos'],
): Promise<void> {
  const variacoes = detalhe.variacoes;
  if (
    variacoes !== undefined &&
    (!Array.isArray(variacoes) ||
      variacoes.some(
        (filho) =>
          !idBlingValido(filho?.id) ||
          filho.id === detalhe.id ||
          !filho.nome ||
          !filho.tipo ||
          !filho.situacao ||
          !['S', 'E'].includes(filho.formato),
      ))
  ) {
    throw new BlingApiError(502, 'Dados incompletos nas variações do produto');
  }
  const fotosPendentes = await ctx.db.transaction().execute(async (trx) => {
    const pendentes = [await gravarCadastro(trx, empresaId, integracaoId, detalhe, resumo)];
    if (variacoes) {
      const filhos = [...variacoes].sort((a, b) => a.id - b.id);
      const idsFilhos = filhos.map(({ id }) => id);
      let removidas = trx
        .updateTable('produtos')
        .set({
          id_bling_produto_pai: null,
          nome_variacao_bling: null,
          ordem_variacao_bling: null,
          herda_dados_pai_bling: null,
        })
        .where('empresa_id', '=', empresaId)
        .where('integracao_id', '=', integracaoId)
        .where('id_bling_produto_pai', '=', detalhe.id);
      if (idsFilhos.length) removidas = removidas.where('id_bling', 'not in', idsFilhos);
      await removidas.execute();
      for (const filho of filhos) {
        pendentes.push(
          await gravarCadastro(trx, empresaId, integracaoId, filho, undefined, detalhe.id),
        );
      }
    }
    return pendentes;
  });
  for (const id of fotosPendentes) {
    if (id) await enfileirarFotos?.(id);
  }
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
  const incremental = selecao.paginaIncremental;
  const limite = incremental?.limite ?? PAGINA_PRODUTOS;
  const marco = selecao.cargaDesde ?? incremental?.verificadoDepoisDe;
  for (let pagina = incremental?.numero ?? 1; ; pagina += 1) {
    const resumos = await client.data<BlingProduto[]>('/produtos', {
      query: {
        pagina,
        limite,
        criterio: 5,
        dataAlteracaoInicial: selecao.dataAlteracaoInicial,
        dataAlteracaoFinal: selecao.dataAlteracaoFinal,
      },
    });
    if (!Array.isArray(resumos) || resumos.some(({ id }) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new BlingApiError(502, 'Resposta inválida na lista de produtos');
    }
    if (incremental && resumos.length > limite) {
      throw new BlingApiError(502, 'A lista de produtos excedeu o limite da reconciliação');
    }
    const visitadosAntesDaPagina = idsVisitados.size;
    const concluidos = marco && resumos.length
      ? await ctx.db.selectFrom('produtos')
        .select(['id', 'id_bling', 'nome', 'tipo', 'situacao', 'formato', 'excluido_bling_em'])
        .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
        .where('id_bling', 'in', resumos.map(({ id }) => id))
        .where('sincronizado_catalogo_em', '>=', marco).execute()
      : [];
    const porId = new Map(concluidos.map((produto) => [Number(produto.id_bling), produto]));
    for (const resumo of resumos) {
      if (idsVisitados.has(resumo.id)) continue;
      idsVisitados.add(resumo.id);
      const persistido = porId.get(resumo.id);
      if (persistido) {
        await selecao.enfileirarFotos?.(persistido.id);
        const filhos = persistido.formato === 'V' ? await ctx.db
          .selectFrom('produtos')
          .select(['id', 'id_bling', 'nome', 'tipo', 'situacao', 'formato'])
          .select((eb) => eb.exists(
            eb.selectFrom('produto_imagens').select('produto_imagens.id')
              .whereRef('produto_imagens.produto_id', '=', 'produtos.id')
              .whereRef('produto_imagens.empresa_id', '=', 'produtos.empresa_id')
              .whereRef('produto_imagens.integracao_id', '=', 'produtos.integracao_id')
              .where('produto_imagens.url_armazenada', 'is', null),
          ).as('foto_pendente'))
          .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
          .where('id_bling_produto_pai', '=', resumo.id).where('excluido_bling_em', 'is', null)
          .$narrowType<{ id_bling: NotNull }>().execute() : [];
        for (const filho of filhos) {
          if (filho.foto_pendente) await selecao.enfileirarFotos?.(filho.id);
        }
        produtos.push({
          ...persistido,
          id: resumo.id,
          situacao: persistido.excluido_bling_em ? 'E' : persistido.situacao,
          variacoes: filhos.map((filho) => ({ ...filho, id: filho.id_bling })),
        });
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
    if (incremental) {
      incremental.proxima(resumos.length === limite ? pagina + 1 : null);
      return produtos;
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
  const variacoes = produtos.flatMap((produto) => produto.variacoes ?? []);
  const itens = new Map([...variacoes, ...produtos].map((produto) => [produto.id, produto]));
  for (const kit of itens.values()) {
    if (kit.formato !== 'E' || kit.situacao === 'E') continue;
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
