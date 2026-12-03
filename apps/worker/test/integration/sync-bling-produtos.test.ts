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

  it('grava fotos do detalhe e localização inicial uma vez, preservando a posição operacional manual', async () => {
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
      { localizacao: '14A', origem: 'bling', principal: false },
      { localizacao: 'BIN-WMS', origem: 'wms', principal: true },
    ]);
    expect(
      await banco
        .selectFrom('produtos')
        .selectAll()
        .where('id', '=', produto.id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({ localizacao_bling: '14A', localizacao_wms: 'BIN-WMS' });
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

  it('registra a referência inicial do Bling em um produto previamente posicionado pelo WMS', async () => {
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
    ).toEqual([{ localizacao: 'BIN-WMS', origem: 'wms', principal: true }]);

    await banco.deleteFrom('produto_localizacoes').where('produto_id', '=', id).execute();
    await banco
      .updateTable('produtos')
      .set({ localizacao_wms: null })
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
