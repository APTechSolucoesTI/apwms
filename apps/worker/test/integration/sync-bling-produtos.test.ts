import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb, migrate, sql, Storage } from '@wms/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkerContext } from '../../src/context.js';
import { handleCacheImagensBling } from '../../src/handlers/cache-imagens-bling.js';
import { syncEstruturas, syncProdutos } from '../../src/handlers/sync-bling-produtos.js';
import {
  BlingApiError,
  type BlingClient,
  type BlingRequestOptions,
} from '../../src/integrations/bling-client.js';

const databaseUrl = process.env.WMS_CATALOG_TEST_DATABASE_URL;
const resumo = {
  id: 16062216471,
  nome: 'Mangueira industrial',
  codigo: 'NAD-001',
  tipo: 'P',
  situacao: 'I',
  formato: 'S',
  imagemURL: 'https://img.example/capa.jpg',
  estoque: { saldoVirtualTotal: 13 },
};
const detalhe = {
  ...resumo,
  gtin: '7891234567895',
  unidade: 'M',
  estoque: { minimo: 1, maximo: 25, localizacao: ' 14A ', saldoVirtualTotal: 13 },
  midia: {
    imagens: {
      internas: [
        {
          link: 'https://img.example/lateral.jpg',
          linkMiniatura: 'https://img.example/lateral-mini.jpg',
          ordem: 1,
        },
        {
          link: 'https://img.example/capa.jpg',
          linkMiniatura: 'https://img.example/capa-mini.jpg',
          ordem: 2,
        },
      ],
      externas: [{ link: 'https://img.example/externa.jpg' }],
    },
  },
};

describe.skipIf(!databaseUrl)('catálogo Bling no PostgreSQL', () => {
  const banco = createDb(databaseUrl ?? '');
  const ctx = { db: banco } as WorkerContext;
  const empresas = new Set<string>();

  beforeAll(async () => migrate(databaseUrl!), 30_000);
  afterEach(async () => {
    for (const empresaId of empresas) {
      await banco.deleteFrom('empresas').where('id', '=', empresaId).execute();
      empresas.delete(empresaId);
    }
  });
  afterAll(async () => banco.destroy());

  async function novaConexao() {
    const empresaId = randomUUID();
    const integracaoId = randomUUID();
    empresas.add(empresaId);
    await banco
      .insertInto('empresas')
      .values({ id: empresaId, nome: 'Teste catálogo', slug: empresaId })
      .execute();
    await banco
      .insertInto('integracao_bling')
      .values({ id: integracaoId, empresa_id: empresaId, client_id: 'cliente-teste' })
      .execute();
    return { empresaId, integracaoId };
  }

  function cliente(
    resolver: (rota: string, opcoes?: BlingRequestOptions) => unknown,
  ): Pick<BlingClient, 'data'> {
    return {
      async data<T>(rota: string, opcoes?: BlingRequestOptions): Promise<T> {
        return resolver(rota, opcoes) as T;
      },
    };
  }

  it('retoma fotos, composição e saldo da página incremental após gravar o cadastro', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const sincronizado = new Date('2026-12-03T11:05:00Z');
    const { id } = await banco.insertInto('produtos').values({
      empresa_id: empresaId, integracao_id: integracaoId, id_bling: resumo.id, codigo: 'KIT-RETOMADA',
      nome: 'Kit da página', formato: 'E', sincronizado_catalogo_em: sincronizado,
    }).returning('id').executeTakeFirstOrThrow();
    const ler = vi.fn((rota: string) => {
      if (rota === '/produtos') return [{ ...resumo, formato: 'E' }];
      throw new Error('O detalhe já está gravado');
    });
    const enfileirarFotos = vi.fn().mockResolvedValue(undefined);
    const proxima = vi.fn();

    const produtos = await syncProdutos(ctx, cliente(ler), empresaId,
      { produtos: 0, kits: 0, componentes: 0 }, vi.fn(), integracaoId, {
        paginaIncremental: { numero: 2, limite: 25, verificadoDepoisDe: sincronizado, proxima },
        enfileirarFotos,
      });

    expect(ler).toHaveBeenCalledTimes(1);
    expect(produtos).toMatchObject([{ id: resumo.id, formato: 'E' }]);
    expect(enfileirarFotos).toHaveBeenCalledWith(id);
    expect(proxima).toHaveBeenCalledWith(null);
  });

  it('sincroniza a localização vinculada sem sobrescrever a posição operacional manual', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const erros: string[] = [];
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    let localizacaoBling = ' 14A ';
    const client = cliente((rota) => {
      if (rota === '/produtos') return [resumo];
      if (rota === `/produtos/${resumo.id}`)
        return { ...detalhe, estoque: { ...detalhe.estoque, localizacao: localizacaoBling } };
      throw new Error(`Rota inesperada: ${rota}`);
    });

    await syncProdutos(
      ctx,
      client,
      empresaId,
      contadores,
      (erro) => erros.push(erro),
      integracaoId,
    );
    const produto = await banco
      .selectFrom('produtos')
      .selectAll()
      .where('integracao_id', '=', integracaoId)
      .executeTakeFirstOrThrow();
    expect(produto).toMatchObject({
      situacao: 'I',
      unidade: 'M',
      gtin: '7891234567895',
      imagem_url: 'https://img.example/capa.jpg',
      localizacao_bling: '14A',
      localizacao_wms: '14A',
    });
    expect(
      await banco
        .selectFrom('produto_imagens')
        .select(['url', 'url_miniatura', 'principal'])
        .where('produto_id', '=', produto.id)
        .orderBy('url')
        .execute(),
    ).toEqual([
      {
        url: 'https://img.example/capa.jpg',
        url_miniatura: 'https://img.example/capa-mini.jpg',
        principal: true,
      },
      { url: 'https://img.example/externa.jpg', url_miniatura: null, principal: false },
      {
        url: 'https://img.example/lateral.jpg',
        url_miniatura: 'https://img.example/lateral-mini.jpg',
        principal: false,
      },
    ]);
    const posicoes = () =>
      banco
        .selectFrom('produto_localizacoes')
        .select(['localizacao', 'origem', 'principal'])
        .where('produto_id', '=', produto.id)
        .orderBy('localizacao')
        .execute();
    expect(await posicoes()).toEqual([{ localizacao: '14A', origem: 'bling', principal: true }]);
    await syncProdutos(
      ctx,
      client,
      empresaId,
      contadores,
      (erro) => erros.push(erro),
      integracaoId,
    );
    expect(await posicoes()).toEqual([{ localizacao: '14A', origem: 'bling', principal: true }]);

    await banco
      .updateTable('produto_localizacoes')
      .set({ principal: false })
      .where('produto_id', '=', produto.id)
      .execute();
    await banco
      .insertInto('produto_localizacoes')
      .values({
        empresa_id: empresaId,
        integracao_id: integracaoId,
        produto_id: produto.id,
        localizacao: 'BIN-WMS',
        origem: 'wms',
        principal: true,
      })
      .execute();
    await banco
      .updateTable('produtos')
      .set({ localizacao_wms: 'BIN-WMS' })
      .where('id', '=', produto.id)
      .execute();
    localizacaoBling = '19B';
    await syncProdutos(
      ctx,
      client,
      empresaId,
      contadores,
      (erro) => erros.push(erro),
      integracaoId,
    );
    expect(await posicoes()).toEqual([
      { localizacao: '19B', origem: 'bling', principal: false },
      { localizacao: 'BIN-WMS', origem: 'wms', principal: true },
    ]);
    expect(
      await banco
        .selectFrom('produtos')
        .selectAll()
        .where('id', '=', produto.id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({ localizacao_bling: '19B', localizacao_wms: 'BIN-WMS' });
    localizacaoBling = ' ';
    await syncProdutos(ctx, client, empresaId, contadores, (erro) => erros.push(erro), integracaoId);
    expect(
      await banco.selectFrom('produtos').select(['localizacao_bling', 'localizacao_wms'])
        .where('id', '=', produto.id).executeTakeFirstOrThrow(),
    ).toEqual({ localizacao_bling: null, localizacao_wms: 'BIN-WMS' });
    expect(await posicoes()).toEqual([{ localizacao: 'BIN-WMS', origem: 'wms', principal: true }]);
    expect(erros).toEqual([]);
  });

  it('retoma a carga após falha sem consultar de novo o detalhe já persistido', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const { rows } = await sql<{ agora: Date }>`select clock_timestamp() as agora`.execute(banco);
    const cargaDesde = rows[0]!.agora;
    const outro = { ...detalhe, id: detalhe.id + 1, codigo: 'NAD-002' };
    let tentativasPrimeiro = 0;
    let indisponivel = true;
    const client = cliente((rota) => {
      if (rota === '/produtos') return [resumo, outro];
      if (rota === '/produtos/' + detalhe.id) {
        tentativasPrimeiro += 1;
        return detalhe;
      }
      if (rota === '/produtos/' + outro.id && !indisponivel) return outro;
      throw new BlingApiError(503, 'Indisponível no ambiente de teste');
    });
    const executar = () => syncProdutos(
      ctx, client, empresaId, { produtos: 0, kits: 0, componentes: 0 },
      () => undefined, integracaoId, { cargaDesde },
    );
    await expect(executar()).rejects.toMatchObject({ statusCode: 503 });
    indisponivel = false;
    expect((await executar()).map(({ id }) => id)).toEqual([detalhe.id, outro.id]);
    expect(tentativasPrimeiro).toBe(1);
  });

  it('retoma o enfileiramento da foto de uma variação persistida com o pai', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const { rows } = await sql<{ agora: Date }>`select clock_timestamp() as agora`.execute(banco);
    const pai = { ...resumo, formato: 'V', imagemURL: undefined };
    const filho = { ...detalhe, id: detalhe.id + 1, codigo: 'FOTO-FILHO' };
    const client = cliente((rota) => rota === '/produtos' ? [pai] : { ...pai, variacoes: [filho] });
    const enfileirarFotos = vi.fn(async () => undefined)
      .mockRejectedValueOnce(new Error('Fila de fotos indisponível'));
    const executar = () => syncProdutos(
      ctx, client, empresaId, { produtos: 0, kits: 0, componentes: 0 },
      () => undefined, integracaoId, { cargaDesde: rows[0]!.agora, enfileirarFotos },
    );
    await expect(executar()).rejects.toThrow('Fila de fotos indisponível');
    const { id } = await banco.selectFrom('produtos').select('id')
      .where('integracao_id', '=', integracaoId).where('id_bling', '=', filho.id).executeTakeFirstOrThrow();
    enfileirarFotos.mockClear();

    await executar();

    expect(enfileirarFotos).toHaveBeenCalledWith(id);
  });

  it('substitui o link da capa por uma foto armazenada pelo WMS', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const principal = 'https://orgbling.s3.amazonaws.com/figura.png?assinatura=teste';
    const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0);
    await syncProdutos(ctx, cliente(() => ({
      ...detalhe, imagemURL: principal, midia: undefined,
    })), empresaId, { produtos: 0, kits: 0, componentes: 0 }, () => undefined, integracaoId, {
      produtoBlingId: detalhe.id,
    });
    const antes = await banco.selectFrom('produtos').select(['id', 'imagem_url'])
      .where('integracao_id', '=', integracaoId).executeTakeFirstOrThrow();
    expect(antes.imagem_url).toBe(principal);
    const root = await mkdtemp(join(tmpdir(), 'apwms-fotos-'));
    const storage = new Storage(root);
    vi.stubGlobal('fetch', async () => new Response(png));
    try {
      await expect(handleCacheImagensBling({
        db: banco, storage, io: { to: () => ({ emit: vi.fn() }) },
      } as unknown as WorkerContext, { data: { empresaId, integracaoId, produtoId: antes.id } }))
        .resolves.toMatchObject({ armazenadas: 1, indisponiveis: 0 });
      const { imagem_url } = await banco.selectFrom('produtos').select('imagem_url')
        .where('id', '=', antes.id).executeTakeFirstOrThrow();
      expect(imagem_url).toMatch(/^\/api\/storage\/produtos\/.+\.png$/);
      expect(await storage.exists(imagem_url!.replace('/api/storage/', ''))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await rm(root, { recursive: true });
    }
  });

  it('usa a cópia local da nova capa ao reordenar fotos já baixadas', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const sincronizar = (imagemURL: string) => syncProdutos(
      ctx, cliente(() => ({ ...detalhe, imagemURL })), empresaId,
      contadores, () => undefined, integracaoId, { produtoBlingId: detalhe.id },
    );
    await sincronizar(detalhe.imagemURL);
    const { id } = await banco.selectFrom('produtos').select('id')
      .where('integracao_id', '=', integracaoId).executeTakeFirstOrThrow();
    const capaOriginal = `/api/storage/produtos/${empresaId}/${id}/${'a'.repeat(64)}.png`;
    const capaNova = `/api/storage/produtos/${empresaId}/${id}/${'b'.repeat(64)}.png`;
    const lateral = detalhe.midia.imagens.internas[0]!.link;
    await banco.updateTable('produtos').set({ imagem_url: capaOriginal })
      .where('id', '=', id).execute();
    await banco.updateTable('produto_imagens').set({ url_armazenada: capaOriginal })
      .where('produto_id', '=', id).where('url', '=', detalhe.imagemURL).execute();
    await banco.updateTable('produto_imagens').set({ url_armazenada: capaNova })
      .where('produto_id', '=', id).where('url', '=', lateral).execute();

    await sincronizar(lateral);

    expect(await banco.selectFrom('produtos').select('imagem_url')
      .where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ imagem_url: capaNova });
  });

  it('conserva a foto local quando o Bling renova o link do mesmo anexo', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const baseUrl = 'https://orgbling.s3.amazonaws.com/figura.png';
    const sincronizar = (assinatura: string) => {
      const link = `${baseUrl}?Assinatura=${assinatura}`;
      return syncProdutos(ctx, cliente(() => ({
        ...detalhe, imagemURL: link, midia: { imagens: { internas: [{ link, anexo: { id: 47 } }] } },
      })), empresaId, contadores, () => undefined, integracaoId, { produtoBlingId: detalhe.id });
    };
    await sincronizar('original');
    const { id } = await banco.selectFrom('produtos').select('id')
      .where('integracao_id', '=', integracaoId).executeTakeFirstOrThrow();
    const caminho = `/api/storage/produtos/${empresaId}/${id}/${'c'.repeat(64)}.png`;
    await banco.updateTable('produto_imagens').set({ url_armazenada: caminho })
      .where('produto_id', '=', id).execute();

    await sincronizar('renovada');

    expect(await banco.selectFrom('produto_imagens').select(['url', 'url_armazenada'])
      .where('produto_id', '=', id).execute()).toEqual([
      { url: `${baseUrl}?Assinatura=renovada`, url_armazenada: caminho },
    ]);
    expect(await banco.selectFrom('produtos').select('imagem_url')
      .where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ imagem_url: caminho });
  });

  it('sincroniza SKU, descrição e preço, preservando dados operacionais num cadastro existente', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const { id } = await banco.insertInto('produtos').values({
      empresa_id: empresaId, integracao_id: integracaoId, id_bling: detalhe.id,
      codigo: 'ANTIGO', nome: 'Nome antigo', situacao: 'I', localizacao_wms: 'WMS-1',
      saldo_fisico: 7, saldo_virtual: 9, modo_separacao: 'medida', orientacao_medida: 'Corte manual',
    }).returning('id').executeTakeFirstOrThrow();
    const lerProduto = () => banco.selectFrom('produtos').selectAll()
      .where('id', '=', id).executeTakeFirstOrThrow();
    const sincronizar = (info: object) => syncProdutos(ctx, cliente(() => info), empresaId,
      contadores, () => undefined, integracaoId, { produtoBlingId: detalhe.id });
    const oficial = {
      id: detalhe.id, codigo: 'NOVO', nome: 'Nome atualizado', descricaoCurta: 'Resumo',
      descricaoComplementar: 'Completa', situacao: 'A', tipo: 'P', formato: 'S',
      preco: 65.12, fornecedor: { precoCusto: 32.04 },
    };
    await sincronizar(oficial);
    const atualizado = await lerProduto();
    expect(atualizado).toMatchObject({
      codigo: 'NOVO', nome: 'Nome atualizado', descricao_curta: 'Resumo',
      descricao_complementar: 'Completa', situacao: 'A', localizacao_wms: 'WMS-1',
      modo_separacao: 'medida', orientacao_medida: 'Corte manual',
    });
    expect([atualizado.preco, atualizado.preco_custo, atualizado.saldo_fisico, atualizado.saldo_virtual]
      .map(Number)).toEqual([65.12, 32.04, 7, 9]);

    await sincronizar({ id: detalhe.id, nome: oficial.nome, tipo: 'P', situacao: 'A', formato: 'S' });
    expect(await lerProduto()).toMatchObject({
      codigo: 'NOVO', descricao_curta: 'Resumo', preco: atualizado.preco, preco_custo: atualizado.preco_custo,
    });

    await sincronizar({ ...oficial, preco: 0, fornecedor: { precoCusto: 0 } });
    const { preco, preco_custo } = await lerProduto();
    expect([preco, preco_custo].map(Number)).toEqual([0, 0]);
  });

  it('importa variações do detalhe oficial do pai e mantém o vínculo no detalhe pontual do filho', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const idPai = 16062216480;
    const filho = { ...resumo, id: 16062216481, codigo: 'VAR-01', preco: 19.9 };
    const pai = { ...resumo, id: idPai, codigo: 'PAI', formato: 'V' };
    const busca = () => banco.selectFrom('produtos').selectAll()
      .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId)
      .where('id_bling', '=', filho.id).executeTakeFirstOrThrow();
    const sincronizar = (id: number, info: object) => syncProdutos(ctx, cliente(() => info), empresaId,
      contadores, () => undefined, integracaoId, { produtoBlingId: id });
    await sincronizar(idPai, {
      ...pai,
      variacoes: [{
        ...filho, variacao: { nome: 'Tamanho:G;Cor:Verde', ordem: 2, produtoPai: { id: idPai, cloneInfo: false } },
      }],
    });
    const primeira = await busca();
    expect(primeira).toMatchObject({
      codigo: 'VAR-01', id_bling_produto_pai: idPai, nome_variacao_bling: 'Tamanho:G;Cor:Verde',
      ordem_variacao_bling: 2, herda_dados_pai_bling: false,
    });
    expect(Number(primeira.preco)).toBe(19.9);

    await sincronizar(filho.id, { ...filho, preco: 25.90 });
    expect(await busca()).toMatchObject({ id: primeira.id, id_bling_produto_pai: idPai });
    await sincronizar(idPai, { ...pai, variacoes: [] });
    expect(await busca()).toMatchObject({ id: primeira.id, id_bling_produto_pai: null, nome_variacao_bling: null });
  });

  it('consulta o cadastro próprio de uma variação em uma página posterior da reconciliação', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const { rows } = await sql<{ agora: Date }>`select clock_timestamp() as agora`.execute(banco);
    const pai = { ...resumo, formato: 'V' };
    const filho = { ...resumo, id: resumo.id + 1, idProdutoPai: pai.id };
    const client = cliente((rota, opcoes) => {
      if (rota === '/produtos') return opcoes?.query?.pagina === 1 ? [pai] : [filho];
      if (rota === `/produtos/${pai.id}`) return { ...pai, variacoes: [filho] };
      if (rota === `/produtos/${filho.id}`) return { ...filho, preco: 23.90 };
      throw new Error(`Rota inesperada: ${rota}`);
    });
    const executar = (numero: number) => syncProdutos(ctx, client, empresaId, contadores,
      () => undefined, integracaoId, {
        paginaIncremental: { numero, limite: 1, verificadoDepoisDe: rows[0]!.agora, proxima: () => {} },
      });
    await executar(1);
    await executar(2);

    const produto = await banco.selectFrom('produtos').select(['preco', 'id_bling_produto_pai'])
      .where('integracao_id', '=', integracaoId).where('id_bling', '=', filho.id).executeTakeFirstOrThrow();
    expect({ ...produto, preco: Number(produto.preco) }).toEqual({ preco: 23.90, id_bling_produto_pai: pai.id });
  });

  it('marca a situação de exclusão do Bling e reativa o mesmo registro quando o produto volta', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const lerProduto = () => banco.selectFrom('produtos').selectAll()
      .where('integracao_id', '=', integracaoId).where('id_bling', '=', detalhe.id).executeTakeFirstOrThrow();
    const sincronizar = (situacao: string) => syncProdutos(ctx, cliente(() => ({ ...detalhe, situacao })),
      empresaId, contadores, () => undefined, integracaoId, { produtoBlingId: detalhe.id });
    await sincronizar('A');
    const { id } = await lerProduto();
    await sincronizar('E');
    const excluido = await lerProduto();
    expect(excluido).toMatchObject({ id, situacao: 'I', excluido_bling_em: expect.any(Date) });
    await sincronizar('E');
    expect((await lerProduto()).excluido_bling_em).toEqual(excluido.excluido_bling_em);
    await sincronizar('A');
    expect(await lerProduto()).toMatchObject({ id, situacao: 'A', excluido_bling_em: null });
  });

  it('complementa a posição prévia do WMS e respeita o desvínculo explícito no mesmo endereço', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const { id } = await banco
      .insertInto('produtos')
      .values({
        empresa_id: empresaId,
        integracao_id: integracaoId,
        id_bling: resumo.id,
        codigo: resumo.codigo,
        nome: resumo.nome,
        localizacao_wms: 'BIN-WMS',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await banco
      .insertInto('produto_localizacoes')
      .values({
        empresa_id: empresaId,
        integracao_id: integracaoId,
        produto_id: id,
        localizacao: 'BIN-WMS',
        origem: 'wms',
        principal: true,
      })
      .execute();
    const client = cliente(() => detalhe);
    const contadores = { produtos: 0, kits: 0, componentes: 0 };

    await syncProdutos(ctx, client, empresaId, contadores, () => undefined, integracaoId, {
      produtoBlingId: resumo.id,
    });

    expect(
      await banco.selectFrom('produtos').selectAll().where('id', '=', id).executeTakeFirstOrThrow(),
    ).toMatchObject({ localizacao_bling: '14A', localizacao_wms: 'BIN-WMS' });
    expect(
      await banco
        .selectFrom('produto_localizacoes')
        .select(['localizacao', 'origem', 'principal'])
        .where('produto_id', '=', id)
        .execute(),
    ).toEqual(expect.arrayContaining([
      { localizacao: '14A', origem: 'bling', principal: false },
      { localizacao: 'BIN-WMS', origem: 'wms', principal: true },
    ]));

    await banco.deleteFrom('produto_localizacoes').where('produto_id', '=', id).execute();
    await banco
      .updateTable('produtos')
      .set({ localizacao_wms: null, localizacao_bling_ignorada: '14a' })
      .where('id', '=', id)
      .execute();
    await syncProdutos(ctx, client, empresaId, contadores, () => undefined, integracaoId, {
      produtoBlingId: resumo.id,
    });
    expect(
      await banco
        .selectFrom('produto_localizacoes')
        .select('id')
        .where('produto_id', '=', id)
        .execute(),
    ).toEqual([]);
  });

  it('reusa etiquetas por empresa, preserva saldos e recupera a autovinculação quando o endereço muda', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const outra = await novaConexao();
    async function local(empresa: string) {
      return await banco.insertInto('estoque_locais').values({ empresa_id: empresa, nome: 'Galpão', tipo: 'galpao' })
        .returning('id').executeTakeFirstOrThrow();
    }
    const { id: localId } = await local(empresaId);
    const { id: localOutro } = await local(outra.empresaId);
    const [destino, destinoOutro] = await banco.insertInto('estoque_bins').values([
      { empresa_id: empresaId, local_id: localId, codigo: 'Especial', nome: 'Endereço antigo', etiqueta: 'A-01-02' },
      { empresa_id: outra.empresaId, local_id: localOutro, codigo: 'A-01-02', nome: 'Mesmo código outra empresa', etiqueta: 'A-01-02' },
    ]).returning('id').execute();
    const detalheProduto = (id: number, referencia: string) => ({ ...detalhe, id, codigo: 'TEST-' + id, estoque: { localizacao: referencia } });
    const importador = (id: number, referencia: string) => syncProdutos(ctx, cliente(() => detalheProduto(id, referencia)), empresaId,
      { produtos: 0, kits: 0, componentes: 0 }, vi.fn(), integracaoId, { produtoBlingId: id });

    await Promise.all([importador(44, ' a-01-02 '), importador(45, 'A-01-02')]);
    const produto = await banco.selectFrom('produtos').select('id').where('empresa_id', '=', empresaId).where('id_bling', '=', 44).executeTakeFirstOrThrow();
    const posicoes = () => banco.selectFrom('produto_localizacoes')
      .select(['id', 'bin_id', 'localizacao', 'quantidade', 'quantidade_validada', 'origem', 'principal'])
      .where('empresa_id', '=', empresaId).orderBy('localizacao').execute();
    const iniciais = await posicoes();
    expect(iniciais).toHaveLength(2);
    expect(iniciais.map(({ bin_id }) => bin_id)).toEqual([destino!.id, destino!.id]);
    expect(iniciais.every(posicao => Number(posicao.quantidade) === 0 && !posicao.quantidade_validada)).toBe(true);
    expect(iniciais.some(posicao => posicao.bin_id === destinoOutro!.id)).toBe(false);

    await banco.updateTable('produto_localizacoes').set({ quantidade: 10, quantidade_validada: true })
      .where('produto_id', '=', produto.id).execute();
    await importador(44, 'C-01');
    const alteradas = await posicoes();
    expect( alteradas.filter(posicao => Number(posicao.quantidade) === 10) ).toHaveLength(1);
    expect(alteradas.find(posicao => posicao.localizacao === 'C-01')).toMatchObject({ quantidade: '0', quantidade_validada: false });
    await banco.deleteFrom('produto_localizacoes').where('produto_id', '=', produto.id).where('localizacao', '=', 'C-01').execute();
    await banco.updateTable('produtos').set({ localizacao_bling_ignorada: 'C-01' }).where('id', '=', produto.id).execute();
    await importador(44, 'c-01');
    expect((await posicoes()).some(posicao => posicao.localizacao === 'C-01')).toBe(false);
    await importador(44, 'D-01');
    await importador(44, 'C-01');
    expect((await posicoes()).some(posicao => posicao.localizacao === 'C-01')).toBe(true);
    expect((await posicoes()).some(posicao => posicao.localizacao === 'D-01')).toBe(false);
  });

  it('interrompe o catálogo no rate limit do detalhe, sem registrar o produto como atualizado', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const throttle = new BlingApiError(429, 'limite');
    const client = cliente((rota) => {
      if (rota === '/produtos') return [resumo];
      throw throttle;
    });
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    await expect(
      syncProdutos(ctx, client, empresaId, contadores, () => undefined, integracaoId),
    ).rejects.toBe(throttle);
    expect(contadores.produtos).toBe(0);
  });

  it('filtra o catálogo pela janela de alteração e consulta diretamente um produto pontual', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const janela = {
      dataAlteracaoInicial: '2026-12-01 12:45:10',
      dataAlteracaoFinal: '2026-12-01 12:55:10',
    };
    const consultas: Array<[string, BlingRequestOptions['query']]> = [];
    const client = cliente((rota, opcoes) => {
      consultas.push([rota, opcoes?.query]);
      return rota === '/produtos' ? [resumo] : detalhe;
    });
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const falha = (erro: string) => {
      throw new Error(erro);
    };

    await syncProdutos(ctx, client, empresaId, contadores, falha, integracaoId, janela);
    expect(consultas).toEqual([
      ['/produtos', { pagina: 1, limite: 100, criterio: 5, ...janela }],
      [`/produtos/${resumo.id}`, undefined],
    ]);

    consultas.length = 0;
    await syncProdutos(ctx, client, empresaId, contadores, falha, integracaoId, {
      produtoBlingId: resumo.id,
    });
    expect(consultas).toEqual([[`/produtos/${resumo.id}`, undefined]]);
    expect(contadores.produtos).toBe(2);

    const excluido = new BlingApiError(404, 'produto excluído');
    const clientSemProduto = cliente(() => {
      throw excluido;
    });
    await expect(
      syncProdutos(ctx, clientSemProduto, empresaId, contadores, falha, integracaoId, {
        produtoBlingId: resumo.id,
      }),
    ).rejects.toBe(excluido);
    expect(contadores.produtos).toBe(2);
  });

  it('importa os componentes de um kit quando o Bling deixa o lançamento de estoque em branco', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const kit = { id: 101, nome: 'Kit', formato: 'E', tipo: 'P', situacao: 'A' };
    const [pai, filho] = await banco
      .insertInto('produtos')
      .values([
        {
          empresa_id: empresaId,
          integracao_id: integracaoId,
          id_bling: kit.id,
          codigo: 'KIT',
          nome: kit.nome,
          formato: kit.formato,
          modo_separacao: 'unidade',
        },
        {
          empresa_id: empresaId,
          integracao_id: integracaoId,
          id_bling: 102,
          codigo: 'PECA',
          nome: 'Peça',
        },
      ])
      .returning('id')
      .execute();
    const client = cliente(() => ({
      tipoEstoque: 'V',
      lancamentoEstoque: '',
      componentes: [{ produto: { id: 102 }, quantidade: 2 }],
    }));
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const erros = vi.fn();

    await syncEstruturas(ctx, client, empresaId, [kit], contadores, erros, integracaoId);

    expect(erros).not.toHaveBeenCalled();
    expect(contadores).toMatchObject({ kits: 1, componentes: 1 });
    const componente = await banco
      .selectFrom('produto_composicoes')
      .select(['componente_id', 'lancamento_estoque'])
      .where('produto_pai_id', '=', pai!.id)
      .executeTakeFirstOrThrow();
    expect(componente).toEqual({ componente_id: filho!.id, lancamento_estoque: '' });
    expect(await banco.selectFrom('produtos').select('modo_separacao').where('id', '=', pai!.id)
      .executeTakeFirstOrThrow()).toEqual({ modo_separacao: 'unidade' });
  });

  it('mantém uma composição anterior se um componente novo ainda não estiver no catálogo', async () => {
    const { empresaId, integracaoId } = await novaConexao();
    const ids = { kit: 101, conhecido: 102, ausente: 103 };
    const [pai, filho] = await banco
      .insertInto('produtos')
      .values([
        {
          empresa_id: empresaId,
          integracao_id: integracaoId,
          id_bling: ids.kit,
          codigo: 'KIT',
          nome: 'Kit',
          formato: 'E',
        },
        {
          empresa_id: empresaId,
          integracao_id: integracaoId,
          id_bling: ids.conhecido,
          codigo: 'PECA',
          nome: 'Peça conhecida',
        },
      ])
      .returning('id')
      .execute();
    await banco
      .insertInto('produto_composicoes')
      .values({
        produto_pai_id: pai!.id,
        componente_id: filho!.id,
        quantidade: 1.5,
        tipo_estoque: 'V',
        lancamento_estoque: 'M',
      })
      .execute();
    const kit = { id: ids.kit, nome: 'Kit', formato: 'E', tipo: 'P', situacao: 'A' };
    const client = cliente(() => ({
      tipoEstoque: 'V',
      lancamentoEstoque: 'M',
      componentes: [{ produto: { id: ids.ausente }, quantidade: 2 }],
    }));
    const contadores = { produtos: 0, kits: 0, componentes: 0 };
    const erros: string[] = [];

    await syncEstruturas(
      ctx,
      client,
      empresaId,
      [kit],
      contadores,
      (erro) => erros.push(erro),
      integracaoId,
    );

    const componentes = await banco
      .selectFrom('produto_composicoes')
      .select(['componente_id', 'quantidade'])
      .where('produto_pai_id', '=', pai!.id)
      .execute();
    expect(componentes.map((linha) => [linha.componente_id, Number(linha.quantidade)])).toEqual([
      [filho!.id, 1.5],
    ]);
    expect(contadores.kits).toBe(0);
    expect(erros).toHaveLength(1);
  });
});
