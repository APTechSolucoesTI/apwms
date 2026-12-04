import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createDb, sql } from '@wms/db';
import { expect, it } from 'vitest';

const url = process.env.WMS_CATALOG_TEST_DATABASE_URL;
const migrations = new URL('../../../../packages/db/migrations/', import.meta.url);

it.skipIf(!url)('migra todas as referências existentes sem replicar saldos ou misturar empresas', async () => {
  const isolated = new URL(url!);
  if (!['127.0.0.1', 'localhost'].includes(isolated.hostname)) throw new Error('Use um PostgreSQL local.');
  const admin = createDb(isolated.toString());
  const schema = 'localizacoes_' + randomUUID().replaceAll('-', '');
  isolated.searchParams.set('options', '-csearch_path=' + schema);
  const db = createDb(isolated.toString());
  await sql`create schema ${sql.id(schema)}`.execute(admin);
  try {
    const arquivos = (await readdir(migrations)).filter(nome => /^\d{4}_.+\.sql$/.test(nome)).sort();
    for (const nome of arquivos.filter(nome => nome < '0024_')) {
      await sql.raw(await readFile(new URL(nome, migrations), 'utf8')).execute(db);
    }
    async function criarContexto(nome: string) {
      const { id: empresa } = await db.insertInto('empresas').values({ nome, slug: nome.toLowerCase() }).returning('id').executeTakeFirstOrThrow();
      const { id: integracao } = await db.insertInto('integracao_bling').values({ empresa_id: empresa, client_id: 'teste' }).returning('id').executeTakeFirstOrThrow();
      return { empresa, integracao };
    }
    const a = await criarContexto('Alfa');
    const b = await criarContexto('Beta');
    const cadastrar = async (dados: typeof a, num: number, referencia: string, excluido?: Date) => await db.insertInto('produtos').values({
      empresa_id: dados.empresa, integracao_id: dados.integracao, id_bling: num, codigo: `SKU-${num}`, nome: `Produto ${num}`,
      localizacao_bling: referencia, excluido_bling_em: excluido, saldo_fisico: 500, saldo_virtual: 500,
    }).returning('id').executeTakeFirstOrThrow();

    const { id: galpao } = await db.insertInto('estoque_locais').values({ empresa_id: a.empresa, nome: 'Galpão A', tipo: 'galpao' }).returning('id').executeTakeFirstOrThrow();
    const { id: existente } = await db.insertInto('estoque_bins').values({ empresa_id: a.empresa, local_id: galpao, codigo: 'A01', etiqueta: 'Est-1', nome: 'Posição existente' }).returning('id').executeTakeFirstOrThrow();
    const primeiro = await cadastrar(a, 11, ' EST-1 ');
    const segundo = await cadastrar(a, 22, 'est-1');
    const terceiro = await cadastrar(a, 33, 'Par-02');
    const comDestinoInativo = await cadastrar(a, 44, 'Fora de operação');
    const outro = await cadastrar(b, 11, 'Est-1');
    const excluido = await cadastrar(b, 22, 'Antiga', new Date());
    const { id: posicao } = await db.insertInto('produto_localizacoes').values({
      empresa_id: a.empresa, produto_id: primeiro.id, integracao_id: a.integracao, localizacao: 'A01', origem: 'wms',
      quantidade_validada: true, quantidade: 7, quantidade_reservada: 2, principal: true,
    }).returning('id').executeTakeFirstOrThrow();
    const { id: localInativo } = await db.insertInto('estoque_locais').values({ empresa_id: a.empresa, nome: 'Local fechado', tipo: 'area', ativo: false }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('estoque_bins').values({ empresa_id: a.empresa, local_id: localInativo, codigo: 'Fora de operação', nome: 'Etiqueta existente' }).execute();

    await sql.raw(await readFile(new URL('0024_localizacoes_bling.sql', migrations), 'utf8')).execute(db);
    const vinculos = async () => await db.selectFrom('produto_localizacoes')
      .select(['id', 'empresa_id', 'produto_id', 'bin_id', 'quantidade', 'quantidade_reservada', 'quantidade_validada', 'origem'])
      .where('empresa_id', 'in', [a.empresa, b.empresa]).orderBy('id').execute();
    const resultado = await vinculos();
    expect(resultado).toHaveLength(4);
    expect(resultado.find(linha => linha.produto_id === primeiro.id)).toMatchObject({
      id: posicao, bin_id: existente, quantidade: '7', quantidade_reservada: '2', quantidade_validada: true, origem: 'wms',
    });
    expect(resultado.find(linha => linha.produto_id === segundo.id)).toMatchObject({
      bin_id: existente, quantidade: '0', quantidade_reservada: '0', quantidade_validada: false, origem: 'bling',
    });
    expect(resultado.find(linha => linha.produto_id === outro.id)?.bin_id).not.toBe(existente);
    expect(resultado.find(linha => linha.produto_id === excluido.id)).toBeUndefined();
    expect(resultado.find(linha => linha.produto_id === comDestinoInativo.id)).toBeUndefined();
    expect(resultado.find(linha => linha.produto_id === terceiro.id)?.bin_id).not.toBe(existente);
    expect(await db.selectFrom('estoque_locais').select('nome').where('empresa_id', 'in', [a.empresa, b.empresa])
      .where('nome', '=', 'Importadas do Bling').execute()).toHaveLength(2);

    await sql`select sincronizar_localizacao_bling(${a.empresa}::uuid, ${primeiro.id}::uuid)`.execute(db);
    await sql`select sincronizar_localizacao_bling(${b.empresa}::uuid, ${terceiro.id}::uuid)`.execute(db);
    expect(await vinculos()).toEqual(resultado);

    await sql.raw(await readFile(new URL('0025_wms_fonte_localizacao.sql', migrations), 'utf8')).execute(db);
    const produtosSobControleWms = await db.selectFrom('produtos').select('id')
      .where('empresa_id', 'in', [a.empresa, b.empresa]).where('localizacao_wms_assumida', '=', true).execute();
    expect(new Set(produtosSobControleWms.map(produto => produto.id)))
      .toEqual(new Set(resultado.map(linha => linha.produto_id)));

    await db.updateTable('produtos').set({ localizacao_bling: 'Outro endereço' }).where('id', '=', segundo.id).execute();
    await sql`select sincronizar_localizacao_bling(${a.empresa}::uuid, ${segundo.id}::uuid)`.execute(db);
    expect(await vinculos()).toEqual(resultado);
  } finally {
    await db.destroy();
    await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(admin);
    await admin.destroy();
  }
}, 30_000);
