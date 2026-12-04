import { createHash } from 'node:crypto';
import { sql } from '@wms/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, notFound, requireAdmin, requireEmpresa } from '../authz/context.js';
import { FullZplError, parseFullZpl } from './full-zpl.js';
import type { Resources } from './resources.js';

const maxBytes = 512 * 1024;
const arquivoSchema = z.object({
  nomeArquivo: z.string().trim().min(1).max(160).regex(/^[^/\\\x00-\x1f]+$/),
  dados: z.base64().max(Math.ceil(maxBytes / 3) * 4),
});
const confirmarSchema = arquivoSchema.extend({
  operacaoId: z.uuid(),
  motivoDuplicidade: z.string().trim().min(8).max(500).optional(),
});

function lerArquivo(input: z.infer<typeof arquivoSchema>) {
  const original = Buffer.from(input.dados, 'base64');
  if (original.length > maxBytes) throw new ApiError(413, 'arquivo_grande', 'A lista pode ter até 512 KB.');
  let conteudo: string;
  try {
    conteudo = new TextDecoder('utf-8', { fatal: true }).decode(original);
  } catch {
    throw new ApiError(422, 'zpl_invalido', 'O arquivo não está em UTF-8. Selecione o TXT original do Mercado Livre.');
  }
  try {
    const parsed = parseFullZpl(conteudo);
    const hash = createHash('sha256').update(parsed.blocks.map(({ zpl }) => zpl.replace(/\r\n?/g, '\n').trim()).join('\n')).digest('hex');
    const envioExterno = /^envio[\s_-]+(\d{3,30})(?=[\s_.-]|$)/i.exec(input.nomeArquivo)?.[1] ?? null;
    return { ...parsed, original, hash, envioExterno, nomeArquivo: input.nomeArquivo };
  } catch (error) {
    if (error instanceof FullZplError) throw new ApiError(422, 'zpl_invalido', error.message);
    throw error;
  }
}

type ArquivoFull = ReturnType<typeof lerArquivo>;
type Db = Resources['db'];
const chave = (sku: string) => sku.trim().toUpperCase();
const campos = ['id', 'codigo', 'nome', 'situacao', 'formato', 'modo_separacao', 'imagem_url', 'gtin', 'excluido_bling_em'] as const;

function excluido(produto: { situacao: string; excluido_bling_em: Date | null }) {
  return produto.situacao.toUpperCase() === 'E' || produto.excluido_bling_em !== null;
}

async function encontrarDuplicidade(db: Db, empresaId: string, arquivo: ArquivoFull) {
  return db.selectFrom('remessas_full')
    .select(['id', 'id_remessa_ml'])
    .where('empresa_id', '=', empresaId)
    .where((eb) => eb.or([
      eb('zpl_hash', '=', arquivo.hash),
      ...(arquivo.envioExterno ? [eb('zpl_envio_externo', '=', arquivo.envioExterno), eb('id_remessa_ml', '=', arquivo.envioExterno)] : []),
    ])).orderBy('criado_em', 'asc').executeTakeFirst();
}

async function montarPrevia(db: Db, empresaId: string, arquivo: ArquivoFull) {
  const skus = [...new Set(arquivo.blocks.map(({ sku }) => chave(sku)))];
  const produtos = await db.selectFrom('produtos').select(campos).select('integracao_id')
    .where('empresa_id', '=', empresaId).where(sql<string>`upper(btrim(codigo))`, 'in', skus).execute();
  const porSku = new Map<string, typeof produtos>();
  for (const produto of produtos) {
    const sku = chave(produto.codigo);
    const atuais = porSku.get(sku) ?? [];
    atuais.push(produto);
    porSku.set(sku, atuais);
  }
  function associados(sku: string) {
    const todos = porSku.get(chave(sku)) ?? [];
    const existentes = todos.filter(produto => !excluido(produto));
    const vinculados = existentes.filter(produto => produto.integracao_id);
    if (vinculados.length) return vinculados;
    return existentes.length ? existentes : todos;
  }
  const kits = produtos.filter(p => p.formato === 'E' || p.modo_separacao === 'kit');
  const composicoes = kits.length ? await db.selectFrom('produto_composicoes').selectAll()
    .where('produto_pai_id', 'in', kits.map(({ id }) => id)).execute() : [];
  const filhosIds = [...new Set(composicoes.map(c => c.componente_id))];
  const filhos = filhosIds.length ? await db.selectFrom('produtos').select(campos).where('empresa_id', '=', empresaId)
    .where('id', 'in', filhosIds).execute() : [];
  const filhosPorId = new Map(filhos.map(f => [f.id, f]));
  const ids = [...new Set([...produtos, ...filhos].map(p => p.id))];
  const posicoes = ids.length ? await db.selectFrom('produto_localizacoes as p')
    .leftJoin('estoque_bins as b', (join) => join.onRef('b.id', '=', 'p.bin_id').onRef('b.empresa_id', '=', 'p.empresa_id'))
    .leftJoin('estoque_locais as l', join => join.onRef('l.id', '=', 'b.local_id').onRef('l.empresa_id', '=', 'b.empresa_id'))
    .select(['p.produto_id', 'p.localizacao', 'p.quantidade', 'p.quantidade_reservada', 'p.quantidade_validada', 'b.etiqueta', 'b.codigo as bin'])
    .where('p.empresa_id', '=', empresaId).where('p.produto_id', 'in', ids)
    .where(eb => eb.or([eb('p.bin_id', 'is', null), eb.and([eb('b.ativo', '=', true), eb('l.ativo', '=', true)])]))
    .orderBy('b.ordem_coleta', 'asc').orderBy('p.principal', 'desc').orderBy('p.criado_em', 'asc').execute() : [];
  const estoque = new Map<string, { local: string; disponivel: number | null }[]>();
  for (const posicao of posicoes) {
    const local = posicao.etiqueta ?? posicao.bin ?? posicao.localizacao;
    if (!local.trim()) continue;
    const valores = estoque.get(posicao.produto_id) ?? [];
    valores.push({ local, disponivel: posicao.quantidade_validada ? Math.max(0, Number(posicao.quantidade) - Number(posicao.quantidade_reservada)) : null });
    estoque.set(posicao.produto_id, valores);
  }
  const agrupados = new Map<string, { sku: string; barcode: string; description: string; quantity: number }>();
  const codigos = new Map<string, Set<string>>();
  for (const { sku, barcode, description, quantity } of arquivo.blocks) {
    const id = JSON.stringify([chave(sku), chave(barcode)]);
    const linha = agrupados.get(id) ?? { sku, barcode, description, quantity: 0 };
    linha.quantity += quantity;
    agrupados.set(id, linha);
    const vinculados = codigos.get(chave(barcode)) ?? new Set<string>();
    vinculados.add(chave(sku));
    codigos.set(chave(barcode), vinculados);
  }
  const demanda = new Map<string, number>();
  const itens = [...agrupados.values()].map((linha) => {
    const candidatos = associados(linha.sku);
    const produto = candidatos.length === 1 ? candidatos[0] : undefined;
    const problemas: string[] = [];
    if (candidatos.length > 1 || (codigos.get(chave(linha.barcode))?.size ?? 0) > 1) problemas.push('Associação ambígua entre SKU e código da etiqueta.');
    if (!candidatos.length) problemas.push('SKU não encontrado nesta empresa.');
    if (produto && (produto.situacao.toUpperCase() !== 'A' || excluido(produto))) problemas.push('Produto inativo ou excluído no Bling.');
    const kit = produto && (produto.formato === 'E' || produto.modo_separacao === 'kit');
    const partes = !produto ? [] : kit
      ? composicoes.filter(c => c.produto_pai_id === produto.id).map(c => ({ produtoId: c.componente_id, quantidade: Number(c.quantidade), nome: filhosPorId.get(c.componente_id)?.nome }))
      : [{ produtoId: produto.id, quantidade: 1, nome: produto.nome }];
    if (kit && (!partes.length || partes.some(p => {
      const filho = filhosPorId.get(p.produtoId);
      return !filho || filho.situacao !== 'A' || excluido(filho) || filho.formato === 'E' || filho.modo_separacao === 'kit' || !Number.isSafeInteger(p.quantidade) || p.quantidade < 1;
    }))) problemas.push('Kit sem composição operacional válida. Revise os componentes no catálogo.');
    for (const parte of partes) demanda.set(parte.produtoId, (demanda.get(parte.produtoId) ?? 0) + parte.quantidade * linha.quantity);
    return { ...linha, produto, kit, partes, problemas };
  });
  return itens.map(({ produto, partes, problemas, kit, ...linha }) => {
    const locais = new Set<string>();
    let disponivel = partes.length ? Number.POSITIVE_INFINITY : 0;
    let saldoDesconhecido = false;
    for (const parte of partes) {
      const lista = estoque.get(parte.produtoId) ?? [];
      const quantidade = lista.reduce((total, p) => total + (p.disponivel ?? 0), 0);
      for (const p of lista) locais.add(p.local);
      disponivel = Math.min(disponivel, parte.quantidade > 0 ? Math.floor(quantidade / parte.quantidade) : 0);
      const sufixo = kit && parte.nome ? ` para ${parte.nome}` : '';
      if (!lista.length) problemas.push(`Sem localização física${sufixo}.`);
      else if (quantidade < (demanda.get(parte.produtoId) ?? 0)) {
        if (lista.some(p => p.disponivel === null)) {
          saldoDesconhecido = true;
          problemas.push(`Saldo físico pendente de validação${sufixo}.`);
        } else problemas.push(`Estoque físico confirmado insuficiente${sufixo}.`);
      }
    }
    return {
      ...linha, produtoId: produto?.id ?? null, nome: produto?.nome ?? null, foto: produto?.imagem_url ?? null,
      gtin: produto?.gtin ?? null, locais: [...locais], disponivel: saldoDesconhecido ? null : disponivel, separado: 0, conferido: 0,
      status: problemas.length ? (problemas.includes('SKU não encontrado nesta empresa.') ? 'nao_encontrado' : 'divergencia') : 'pronto',
      problemas: [...new Set(problemas)],
    };
  });
}

export function registerFullImport(app: FastifyInstance, { db }: Resources) {
  const prefix = '/api/remessas-full/importacoes/zpl';
  app.post(prefix + '/previa', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const arquivo = lerArquivo(arquivoSchema.parse(req.body));
    const [itens, duplicidade] = await Promise.all([
      montarPrevia(db, empresaId, arquivo), encontrarDuplicidade(db, empresaId, arquivo),
    ]);
    return { envioExterno: arquivo.envioExterno, totalQuantity: arquivo.totalQuantity, itens, duplicidade: duplicidade ?? null };
  });

  app.post(prefix + '/confirmar', async (req, reply) => {
    const { empresaId, userId } = requireAdmin(req.ctx);
    const input = confirmarSchema.parse(req.body);
    const arquivo = lerArquivo(input);
    const resultado = await db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`full-import:${empresaId}`}, 0))`.execute(trx);
      const existente = await trx.selectFrom('remessas_full').select(['id', 'zpl_hash'])
        .where('empresa_id', '=', empresaId).where('zpl_operacao', '=', input.operacaoId).executeTakeFirst();
      if (existente) {
        if (existente.zpl_hash !== arquivo.hash) throw new ApiError(409, 'operacao_reutilizada', 'Analise novamente o arquivo para iniciar outra importação.');
        return { id: existente.id, criado: false };
      }
      const duplicidade = await encontrarDuplicidade(trx, empresaId, arquivo);
      if (duplicidade && !input.motivoDuplicidade) throw new ApiError(409, 'remessa_duplicada', 'Já há uma remessa com esse envio ou arquivo. Confira a remessa anterior.');
      const itens = await montarPrevia(trx, empresaId, arquivo);
      if (itens.some(i => i.status !== 'pronto')) throw new ApiError(422, 'divergencias_full', 'Corrija as divergências do catálogo ou estoque e analise o arquivo novamente.');
      const referencia = arquivo.envioExterno ?? `ZPL-${input.operacaoId.slice(0, 8)}`;
      const remessa = await trx.insertInto('remessas_full').values({
        empresa_id: empresaId, id_remessa_ml: duplicidade ? `${referencia}-${input.operacaoId.slice(0, 8)}` : referencia,
        status_wms: 'separando', qtd_itens: itens.length, qtd_itens_confirmados: 0, data_criacao: new Date(),
        zpl_original: arquivo.original, zpl_nome: arquivo.nomeArquivo, zpl_hash: arquivo.hash,
        zpl_envio_externo: arquivo.envioExterno, zpl_operacao: input.operacaoId,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('remessa_itens').values(itens.map((i) => ({
        remessa_id: remessa.id, produto_id: i.produtoId, sku: i.sku, titulo: i.nome,
        descricao_etiqueta_ml: i.description, codigo_etiqueta_ml: i.barcode, ean: i.gtin,
        qtd_conferida_zpl: 0,
        qtd_solicitada: i.quantity, qtd_confirmada: i.quantity, bin: i.locais.join(' · '),
      }))).execute();
      await trx.insertInto('auditoria').values({
        empresa_id: empresaId, usuario_id: userId, acao: 'full.zpl.importado', entidade_tipo: 'remessa_full', entidade_id: remessa.id,
        metadados: { envio: arquivo.envioExterno, hash: arquivo.hash, etiquetas: arquivo.totalQuantity, duplicata_de: duplicidade?.id, motivo: input.motivoDuplicidade },
      }).execute();
      return { id: remessa.id, criado: true };
    });
    return reply.code(resultado.criado ? 201 : 200).send({ id: resultado.id });
  });

  app.get('/api/remessas-full/:id/etiquetas/original', async (req, reply) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const remessa = await db.selectFrom('remessas_full').select(['zpl_original', 'zpl_nome'])
      .where('empresa_id', '=', empresaId).where('id', '=', id).executeTakeFirst();
    if (!remessa?.zpl_original) throw notFound();
    const nome = encodeURIComponent(remessa.zpl_nome ?? 'etiquetas.zpl').replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
    return reply.header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', `attachment; filename="etiquetas.zpl"; filename*=UTF-8''${nome}`)
      .type('application/octet-stream').send(remessa.zpl_original);
  });
}
