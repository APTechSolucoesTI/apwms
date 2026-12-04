import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { requireAdmin, requireEmpresa, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';
import { BlingRateLimiter, BlingThrottleError, blingRateScope, decryptSecret, encryptSecret, recordBlingThrottle, sql, type DB } from '@wms/db';
import type { Expression, ExpressionBuilder, SqlBool, Transaction } from 'kysely';

const connectSchema = z.object({
  /** Nome da conexão: identifica a unidade (ex.: Nadel CNC, Nadel Pneumática). */
  nome: z.string().trim().min(1).max(80),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

async function fetchBling(limiter: BlingRateLimiter, url: string | URL, init: RequestInit) {
  const oauth = new URL(url).pathname.endsWith('/oauth/token');
  try {
    await limiter.take(oauth);
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (response.status === 429) throw await recordBlingThrottle(response, limiter, oauth);
    return response;
  } catch (error) {
    if (error instanceof BlingThrottleError) {
      throw new ApiError(429, 'bling_rate_limit', error.message);
    }
    throw error;
  }
}

function solicitarCargaCompleta(r: Resources, empresaId: string, integracaoId: string) {
  return r.queues['wms-sync-bling'].add(
    'sync', { empresaId, integracaoId, modo: 'completo' },
    { attempts: 1, deduplication: { id: `catalogo-${integracaoId}` } },
  );
}

function exigirBlingHabilitado(r: Resources) {
  if (!r.env.BLING_REQUESTS_ENABLED) {
    throw new ApiError(503, 'bling_pausado', 'As chamadas do WMS ao Bling estão pausadas.');
  }
}

export function registerBling(app: FastifyInstance, r: Resources) {
  /**
   * Lista as conexões Bling da empresa do WMS.
   *
   * A Nadel tem três unidades no Bling (CNC, Pneumática e Ferramentas), cada
   * uma com credencial, token e catálogo próprios. Por isso a listagem é por
   * conexão, não uma única integração.
   */
  app.get('/api/integrations/bling', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db
      .selectFrom('integracao_bling')
      .select([
        'id',
        'nome',
        'client_id',
        'conectado_em',
        'atualizado_em',
        'escopos',
        'empresa_bling_id',
        'empresa_bling_nome',
        'encrypted_access_token',
        'encrypted_client_secret',
      ])
      .where('empresa_id', '=', c.empresaId)
      .orderBy('nome', 'asc')
      .execute();

    // Contadores do catálogo e última sync de cada conexão.
    const [produtosPorConexao, kitsPorConexao, anunciosPorConexao, syncs] = await Promise.all([
      r.db
        .selectFrom('produtos')
        .select(['integracao_id', (eb) => eb.fn.countAll<number>().as('total')])
        .where('empresa_id', '=', c.empresaId)
        .groupBy('integracao_id')
        .execute(),
      r.db
        .selectFrom('produtos')
        .select(['integracao_id', (eb) => eb.fn.countAll<number>().as('total')])
        .where('empresa_id', '=', c.empresaId)
        .where('formato', '=', 'E')
        .groupBy('integracao_id')
        .execute(),
      r.db
        .selectFrom('mlb_sku_map')
        .select(['integracao_id', (eb) => eb.fn.countAll<number>().as('total')])
        .where('empresa_id', '=', c.empresaId)
        .groupBy('integracao_id')
        .execute(),
      r.db
        .selectFrom('sincronizacao_log')
        .selectAll()
        .where('empresa_id', '=', c.empresaId)
        .where('provedor', '=', 'bling')
        .orderBy('iniciado_em', 'desc')
        .limit(50)
        .execute(),
    ]);

    const contagem = (lista: { integracao_id: string | null; total: number }[], id: string) =>
      Number(lista.find((item) => item.integracao_id === id)?.total ?? 0);

    const ultimaSyncPorConexao = new Map<string, (typeof syncs)[number]>();
    for (const sync of syncs) {
      if (sync.integracao_id && !ultimaSyncPorConexao.has(sync.integracao_id))
        ultimaSyncPorConexao.set(sync.integracao_id, sync);
    }

    const conexoes = rows.map((row) => ({
      id: row.id,
      nome: row.nome,
      client_id: row.client_id,
      // Só é "conectado" com access_token válido; um registro sem token não conta.
      conectado: !!row.encrypted_access_token,
      tem_credenciais: !!row.encrypted_client_secret,
      autorizacao_pendente: !row.encrypted_access_token,
      conectado_em: row.conectado_em,
      atualizado_em: row.atualizado_em,
      empresa_bling_id: row.empresa_bling_id,
      empresa_bling_nome: row.empresa_bling_nome,
      escopos: row.escopos,
      ultima_sincronizacao: ultimaSyncPorConexao.get(row.id) ?? null,
      catalogo: {
        produtos: contagem(produtosPorConexao, row.id),
        kits: contagem(kitsPorConexao, row.id),
        anuncios_mlb: contagem(anunciosPorConexao, row.id),
      },
    }));

    // Totais da empresa, somando todas as conexões.
    const catalogo = conexoes.reduce(
      (acc, item) => ({
        produtos: acc.produtos + item.catalogo.produtos,
        kits: acc.kits + item.catalogo.kits,
        anuncios_mlb: acc.anuncios_mlb + item.catalogo.anuncios_mlb,
      }),
      { produtos: 0, kits: 0, anuncios_mlb: 0 },
    );

    return {
      conexoes,
      catalogo,
      chamadas_habilitadas: r.env.BLING_REQUESTS_ENABLED,
      // Compatibilidade com a tela anterior: a primeira conexão é a principal.
      conectado: conexoes.some((item) => item.conectado),
      tem_credenciais: conexoes.some((item) => item.tem_credenciais),
      autorizacao_pendente: conexoes.length > 0 && conexoes.every((item) => !item.conectado),
      ultima_sincronizacao: syncs[0] ?? null,
    };
  });

  app.get('/api/integrations/bling/syncs', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { integracaoId } = z
      .object({ integracaoId: z.string().uuid().optional() })
      .parse(req.query);
    const base = r.db
      .selectFrom('sincronizacao_log')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .where('provedor', '=', 'bling');
    const rows = await (integracaoId
      ? base.where('integracao_id', '=', integracaoId)
      : base
    )
      .orderBy('iniciado_em', 'desc')
      .limit(20)
      .execute();
    return rows;
  });

  /** Exclui uma conexão Bling e o catálogo que veio dela. */
  app.delete('/api/integrations/bling/:id', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const comCatalogo = await r.db.selectFrom('produtos').select('id')
      .where('integracao_id', '=', id).where('empresa_id', '=', c.empresaId).executeTakeFirst();
    if (comCatalogo) {
      throw new ApiError(409, 'catalogo_existente', 'Esta conexão possui produtos vinculados. Revise o catálogo antes de remover a conexão.');
    }
    const removida = await r.db
      .deleteFrom('integracao_bling')
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .where('encrypted_access_token', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!removida) throw new ApiError(404, 'not_found', 'Conexão Bling não encontrada.');
    await r.db.insertInto('auditoria').values({
      empresa_id: c.empresaId,
      usuario_id: c.userId,
      acao: 'bling.integracao.removida',
      entidade_tipo: 'integracao',
      entidade_id: id,
    }).execute();
    return { ok: true };
  });

  /**
   * Renomeia uma conexão Bling. O nome identifica a unidade (Nadel CNC,
   * Nadel Pneumática, Nadel Ferramentas) e é a chave usada na tela.
   */
  app.patch('/api/integrations/bling/:id', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ nome: z.string().trim().min(1, 'Informe o nome da conexão').max(80) }).parse(req.body);

    const atualizada = await r.db
      .updateTable('integracao_bling')
      .set({ nome: b.nome, atualizado_em: new Date() })
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .returning(['id', 'nome'])
      .executeTakeFirst();
    if (!atualizada) throw new ApiError(404, 'not_found', 'Conexão Bling não encontrada.');

    await r.db.insertInto('auditoria').values({
      empresa_id: c.empresaId,
      usuario_id: c.userId,
      acao: 'bling.integracao.renomeada',
      entidade_tipo: 'integracao',
      entidade_id: id,
      metadados: { nome: b.nome },
    }).execute();
    return atualizada;
  });

  app.post('/api/integrations/bling/connect', async (req) => {
    const c = requireAdmin(req.ctx);
    exigirBlingHabilitado(r);
    const b = connectSchema.parse(req.body);
    const redirectUri = new URL('/api/integrations/bling/callback', r.env.APP_URL).href;

    // Salva o client_secret criptografado associado ao client_id para usar no callback.
    // A chave da conexão é o NOME: cada unidade da Nadel tem sua própria conta no
    // Bling e, portanto, sua própria credencial.
    const agora = new Date();
    const existente = await r.db
      .selectFrom('integracao_bling')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .where('nome', '=', b.nome)
      .executeTakeFirst();

    let integracaoId: string;
    const encryptedClientSecret = encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY);
    if (existente) {
      integracaoId = existente.id;
    } else {
      const criada = await r.db
        .insertInto('integracao_bling')
        .values({
          empresa_id: c.empresaId,
          nome: b.nome,
          client_id: b.client_id,
          encrypted_client_secret: encryptedClientSecret,
          atualizado_em: agora,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      integracaoId = criada.id;
    }

    const state = randomBytes(32).toString('base64url');
    await r.redis.setex(`wms:oauth:bling:${state}`, 600, JSON.stringify({
      integracaoId, empresaId: c.empresaId, userId: c.userId, clientId: b.client_id, encryptedClientSecret,
    }));

    const url = new URL('https://www.bling.com.br/Api/v3/oauth/authorize');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', b.client_id);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return { authorizeUrl: url.toString(), redirectUri };
  });

  app.get('/api/integrations/bling/callback', async (req, reply) => {
    const c = requireAdmin(req.ctx);
    exigirBlingHabilitado(r);
    const query = z.object({ code: z.string().min(1), state: z.string().regex(/^[\w-]{43}$/) }).parse(req.query);
    const rawState = await r.redis.getdel(`wms:oauth:bling:${query.state}`);
    if (!rawState) throw new ApiError(400, 'oauth_state', 'Autorização expirada. Conecte novamente.');
    const state = z.object({
      integracaoId: z.string().uuid(), clientId: z.string().min(1), encryptedClientSecret: z.string().min(1),
      empresaId: z.string().uuid(), userId: z.string().uuid(),
    }).parse(JSON.parse(rawState) as unknown);
    if (state.empresaId !== c.empresaId || state.userId !== c.userId) {
      throw new ApiError(403, 'oauth_state', 'Inicie a autorização com esta sessão.');
    }

    const existente = await r.db
      .selectFrom('integracao_bling')
      .selectAll()
      .where('id', '=', state.integracaoId)
      .where('empresa_id', '=', state.empresaId)
      .executeTakeFirst();
    if (!existente) {
      throw new ApiError(400, 'integracao_nao_encontrada', 'Integração Bling não encontrada. Conecte novamente.');
    }
    const empresaId = existente.empresa_id;
    const clientId = state.clientId;
    const limiter = new BlingRateLimiter(
      r.redis, blingRateScope(existente.empresa_bling_id, existente.id),
    );

    const clientSecret = decryptSecret(state.encryptedClientSecret, r.env.CREDENTIALS_ENCRYPTION_KEY);

    const redirectUri = new URL('/api/integrations/bling/callback', r.env.APP_URL).href;

    // Troca o código por access_token usando Basic Auth (client_id:client_secret no cabeçalho).
    const tokenUrl = new URL('https://api.bling.com.br/Api/v3/oauth/token');
    const params = new URLSearchParams();
    params.set('grant_type', 'authorization_code');
    params.set('code', query.code);
    params.set('redirect_uri', redirectUri);

    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    const tokenResponse = await fetchBling(limiter, tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: '1.0',
        'enable-jwt': '1',
        Authorization: `Basic ${basicAuth}`,
      },
      body: params,
    });

    if (!tokenResponse.ok) {
      // Registra a falha para aparecer na tela de integrações.
      await r.db
        .insertInto('sincronizacao_log')
        .values({
          empresa_id: empresaId,
          provedor: 'bling',
          tipo: 'oauth',
          status: 'erro',
          erro: `Troca de código por token falhou (HTTP ${tokenResponse.status}).`,
        })
        .execute()
        .catch(() => undefined);
      throw new ApiError(
        400,
        'oauth_error',
        `O Bling recusou a troca do código (HTTP ${tokenResponse.status}).`,
      );
    }

    const tokenData = (await tokenResponse.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    const accessToken: string = tokenData.access_token ?? '';
    const refreshToken: string | null = tokenData.refresh_token ?? null;

    if (!accessToken) throw new ApiError(400, 'oauth_error', 'Access token não retornado pelo Bling.');

    // Busca dados básicos da empresa no Bling para armazenar company_id
    let empresaBlingId: string | null = null;
    let empresaBlingNome: string | null = null;
    try {
      const empresaBling = await fetchBling(limiter, 'https://api.bling.com.br/Api/v3/empresas/me/dados-basicos', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      if (empresaBling.ok) {
        const empresaJson = (await empresaBling.json()) as {
          data?: { id?: string; nome?: string };
          id?: string;
          nome?: string;
        };
        empresaBlingId = String(empresaJson.data?.id ?? empresaJson.id ?? '') || null;
        empresaBlingNome = (empresaJson.data?.nome ?? empresaJson.nome ?? '') || null;
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, 'bling_identity', 'Não foi possível consultar a conta Bling. Autorize novamente.');
    }
    if (!empresaBlingId) {
      throw new ApiError(502, 'bling_identity', 'O Bling não retornou a identidade da conta. Autorize novamente.');
    }
    if (existente.empresa_bling_id && empresaBlingId !== existente.empresa_bling_id) {
      throw new ApiError(409, 'empresa_bling_divergente', 'Autorize a mesma conta Bling vinculada ao catálogo desta conexão.');
    }

    const agora = new Date();

    await r.db
      .updateTable('integracao_bling')
      .set({
        client_id: clientId,
        encrypted_client_secret: state.encryptedClientSecret,
        encrypted_access_token: encryptSecret(accessToken, r.env.CREDENTIALS_ENCRYPTION_KEY),
        encrypted_refresh_token: refreshToken
          ? encryptSecret(refreshToken, r.env.CREDENTIALS_ENCRYPTION_KEY)
          : existente.encrypted_refresh_token,
        escopos: tokenData.scope?.split(/\s+/).filter(Boolean) ?? existente.escopos,
        empresa_bling_id: empresaBlingId,
        empresa_bling_nome: empresaBlingNome ?? existente.empresa_bling_nome,
        // conectado_em é o momento da autorização (a tela mostra "Autorizado em ...").
        // A expiração do token é outra informação e fica em atualizado_em.
        conectado_em: agora,
        atualizado_em: agora,
      })
      .where('id', '=', state.integracaoId)
      .execute();

    await r.db.insertInto('auditoria').values({
      empresa_id: empresaId,
      usuario_id: req.ctx?.userId ?? null,
      acao: 'bling.integracao.conectada',
      entidade_tipo: 'integracao',
      metadados: { client_id: clientId, empresa_bling_id: empresaBlingId ?? null },
    }).execute();

    // Dispara sincronização automática de produtos, estoque, estrutura e anúncios
    // apenas desta conexão: as outras unidades têm catálogos separados.
    if (!existente.conectado_em) await solicitarCargaCompleta(r, empresaId, state.integracaoId);
    return reply.redirect('/settings/integracao');
  });

  /**
   * Diagnóstico: testa a credencial chamando a API do Bling e devolve o motivo
   * exato de qualquer falha. É o que o operador usa para descobrir por que
   * a sincronização não traz produtos.
   */
  app.post('/api/integrations/bling/diagnostico', async (req) => {
    const c = requireAdmin(req.ctx);
    exigirBlingHabilitado(r);
    const { integracaoId } = z
      .object({ integracaoId: z.string().uuid().optional() })
      .parse(req.body ?? {});
    const base = r.db
      .selectFrom('integracao_bling')
      .selectAll()
      .where('empresa_id', '=', c.empresaId);
    const row = integracaoId
      ? await base.where('id', '=', integracaoId).executeTakeFirst()
      : await base.orderBy('conectado_em', 'desc').executeTakeFirst();

    if (!row) throw new ApiError(404, 'nao_integrado', 'Nenhuma integração Bling cadastrada.');
    if (!row.encrypted_client_secret)
      throw new ApiError(409, 'sem_client_secret', 'Client Secret não informado. Preencha e conecte novamente.');
    if (!row.encrypted_access_token)
      throw new ApiError(
        409,
        'autorizacao_pendente',
        `A conta "${row.nome}" ainda não foi autorizada no Bling. Clique em "Conectar" e autorize.`,
      );

    const limiter = new BlingRateLimiter(
      r.redis, blingRateScope(row.empresa_bling_id, row.id),
    );
    const headers = {
      Authorization: 'Bearer ' + decryptSecret(row.encrypted_access_token, r.env.CREDENTIALS_ENCRYPTION_KEY),
      Accept: 'application/json',
    };
    const empresa = await fetchBling(limiter, 'https://api.bling.com.br/Api/v3/empresas/me/dados-basicos', { headers });
    const produtos = empresa.ok
      ? await fetchBling(limiter, 'https://api.bling.com.br/Api/v3/produtos?pagina=1&limite=1', { headers })
      : undefined;
    return {
      conexao: row.nome,
      access_token_valido: empresa.ok,
      empresa_status: empresa.status,
      produtos_status: produtos?.status ?? null,
    };
  });

  /**
   * Sincroniza uma conexão Bling (ou todas, quando não se informa a conexão).
   * Cada unidade da Nadel tem o seu próprio catálogo, então a sincronização
   * é escopada por conexão.
   */
  app.post('/api/integrations/bling/sync', async (req) => {
    const c = requireAdmin(req.ctx);
    exigirBlingHabilitado(r);
    const { integracaoId } = z
      .object({ integracaoId: z.string().uuid().optional() })
      .parse(req.body ?? {});

    const conexoes = integracaoId
      ? await r.db
          .selectFrom('integracao_bling')
          .select(['id', 'nome'])
          .where('id', '=', integracaoId)
          .where('empresa_id', '=', c.empresaId)
          .where('encrypted_access_token', 'is not', null)
          .where('empresa_bling_id', 'is not', null)
          .execute()
      : await r.db
          .selectFrom('integracao_bling')
          .select(['id', 'nome'])
          .where('empresa_id', '=', c.empresaId)
          .where('encrypted_access_token', 'is not', null)
          .where('empresa_bling_id', 'is not', null)
          .execute();

    if (!conexoes.length)
      throw new ApiError(404, 'nao_integrado', 'Nenhuma conexão Bling autorizada para sincronizar.');

    const jobs: { integracaoId: string; nome: string; jobId: string | null }[] = [];
    for (const conexao of conexoes) {
      const job = await solicitarCargaCompleta(r, c.empresaId, conexao.id);
      jobs.push({ integracaoId: conexao.id, nome: conexao.nome, jobId: job.id ?? null });
    }

    await r.db.insertInto('auditoria').values({
      empresa_id: c.empresaId,
      usuario_id: c.userId,
      acao: 'bling.sync.solicitado',
      entidade_tipo: 'integracao',
      metadados: { conexoes: jobs.map((j) => j.nome) },
    }).execute();
    return { ok: true, jobs };
  });

  app.post('/api/produtos/:id/sincronizar', async (req, reply) => {
    const c = requireAdmin(req.ctx);
    exigirBlingHabilitado(r);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const produto = await r.db.selectFrom('produtos as p')
      .innerJoin('integracao_bling as i', (join) => join.onRef('i.id', '=', 'p.integracao_id')
        .onRef('i.empresa_id', '=', 'p.empresa_id'))
      .select(['p.id_bling', 'i.id as integracao_id'])
      .where('p.id', '=', id).where('p.empresa_id', '=', c.empresaId)
      .where('i.encrypted_access_token', 'is not', null)
      .where('i.empresa_bling_id', 'is not', null).executeTakeFirst();
    if (!produto?.id_bling) throw new ApiError(404, 'produto_sem_conexao', 'Produto sem uma conexão Bling autorizada.');
    const job = await r.queues['wms-sync-bling'].add('sync', {
      empresaId: c.empresaId, integracaoId: produto.integracao_id, modo: 'produto', produtoBlingId: Number(produto.id_bling),
    }, {
      attempts: 3, backoff: { type: 'bling' },
      deduplication: { id: `produto-${produto.integracao_id}-${produto.id_bling}`, keepLastIfActive: true },
    });
    return reply.code(202).send({ ok: true, jobId: job.id ?? null });
  });

  /**
   * Listagem de produtos com filtros, ordenação e paginação.
   *
   * A busca cobre SKU, descrição, código de barras e MLB — o operador digita
   * qualquer um deles e encontra o produto. Os filtros de estoque e de
   * localização respondem ao que a operação precisa achar rápido: "o que está
   * sem localização" e "o que está disponível".
   */
  app.get('/api/produtos', async (req) => {
    const c = requireEmpresa(req.ctx);
    const q = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
        /** Busca global: SKU, descrição, GTIN ou MLB. */
        search: z.string().trim().max(150).optional(),
        catalogo: z.enum(['operacional', 'legado', 'todos']).default('operacional'),
        /** Conexão Bling (unidade) do catálogo. */
        integracaoId: z.string().uuid().optional(),
        /** 'A' ativo | 'I' inativo | 'todos'. */
        situacao: z.enum(['A', 'I', 'todos']).default('todos'),
        /** Filtro por posição de estoque. */
        localizacao: z.string().trim().optional(),
        /** 'com' só os produtos com localização | 'sem' só os demais. */
        localizacaoStatus: z.enum(['com', 'sem']).optional(),
        /** Disponibilidade de estoque. */
        disponibilidade: z.enum(['disponivel', 'zerado', 'reservado']).optional(),
        /** 'com' só os que têm MLB vinculado | 'sem' os que não têm. */
        mlb: z.enum(['com', 'sem']).optional(),
        imagem: z.enum(['com', 'sem']).optional(),
        /** Formato do produto no Bling. */
        formato: z.enum(['S', 'V', 'E']).optional(),
        /** Modo de separação configurado. */
        modo: z.enum(['unidade', 'kit', 'medida']).optional(),
        /** Coluna de ordenação. */
        orderBy: z
          .enum([
            'nome',
            'codigo',
            'localizacao_wms',
            'saldo_fisico',
            'saldo_virtual',
            'saldo_disponivel',
            'situacao',
            'atualizado_em',
          ])
          .default('nome'),
        order: z.enum(['asc', 'desc']).default('asc'),
      })
      .parse(req.query);

    const base = r.db.selectFrom('produtos').where('empresa_id', '=', c.empresaId);
    const porConexao = q.integracaoId ? base.where('integracao_id', '=', q.integracaoId) : base;

    const filtros = (eb: ExpressionBuilder<DB, 'produtos'>) => {
      const condicoes: Expression<SqlBool>[] = [];
      if (q.catalogo !== 'todos') {
        const sku = sql<string>`lower(btrim(${eb.ref('produtos.codigo')}))`;
        const copiaAnterior = eb.and([
          eb('produtos.integracao_id', 'is', null),
          eb('produtos.id_bling', 'is not', null),
          eb(sku, '!=', ''),
          eb.exists(
            eb.selectFrom('produtos as vinculado')
              .select('vinculado.id')
              .whereRef('vinculado.empresa_id', '=', 'produtos.empresa_id')
              .whereRef('vinculado.id_bling', '=', 'produtos.id_bling')
              .where('vinculado.integracao_id', 'is not', null)
              .where('vinculado.id_bling', 'is not', null)
              .where((interno) => interno(sql<string>`lower(btrim(${interno.ref('vinculado.codigo')}))`, '=', sku)),
          ),
        ]);
        condicoes.push(q.catalogo === 'legado' ? copiaAnterior : eb.not(copiaAnterior));
      }
      if (q.search) {
        const termo = `%${q.search.toLowerCase()}%`;
        condicoes.push(
          eb.or([
            eb('codigo', 'ilike', termo),
            eb('nome', 'ilike', termo),
            eb('gtin', 'ilike', termo),
            sql<SqlBool>`exists (select 1 from unnest(${eb.ref('mlb_ids')}) as mlb(id) where mlb.id ilike ${termo})`,
          ]),
        );
      }
      if (q.situacao !== 'todos') condicoes.push(eb('situacao', '=', q.situacao));
      if (q.formato) condicoes.push(eb('formato', '=', q.formato));
      if (q.modo) condicoes.push(eb('modo_separacao', '=', q.modo));
      if (q.localizacao) {
        const termo = `%${q.localizacao}%`;
        condicoes.push(eb.or([
          eb('localizacao_wms', 'ilike', termo),
          eb.exists(eb.selectFrom('produto_localizacoes as p')
            .leftJoin('estoque_bins as b', (join) => join.onRef('b.id', '=', 'p.bin_id')
              .onRef('b.empresa_id', '=', 'p.empresa_id'))
            .select('p.id').whereRef('p.produto_id', '=', 'produtos.id')
            .whereRef('p.empresa_id', '=', 'produtos.empresa_id')
            .where((ref) => ref.or([ref('p.localizacao', 'ilike', termo), ref('b.codigo', 'ilike', termo), ref('b.etiqueta', 'ilike', termo)]))),
        ]));
      }
      if (q.localizacaoStatus === 'com')
        condicoes.push(
          eb('localizacao_wms', 'is not', null),
          eb('localizacao_wms', '!=', ''),
        );
      if (q.localizacaoStatus === 'sem')
        condicoes.push(
          eb.or([eb('localizacao_wms', 'is', null), eb('localizacao_wms', '=', '')]),
        );
      if (q.disponibilidade === 'disponivel')
        condicoes.push(eb('saldo_virtual', '>', 0));
      if (q.disponibilidade === 'zerado')
        condicoes.push(eb('saldo_fisico', '=', 0));
      if (q.disponibilidade === 'reservado')
        condicoes.push(
          eb('saldo_fisico', '>', 0),
          eb('saldo_virtual', '<=', 0),
        );
      if (q.mlb) condicoes.push(q.mlb === 'com'
        ? sql<SqlBool>`cardinality(${eb.ref('mlb_ids')}) > 0`
        : sql<SqlBool>`cardinality(${eb.ref('mlb_ids')}) = 0`);
      if (q.imagem) condicoes.push(eb('imagem_url', q.imagem === 'com' ? 'is not' : 'is', null));
      return eb.and(condicoes);
    };

    const filtrado = porConexao.where((eb) => filtros(eb));

    // Disponível = físico - reservado.
    const [items, total] = await Promise.all([
      filtrado
        .selectAll()
        .orderBy(q.orderBy === 'saldo_disponivel' ? 'saldo_virtual' : q.orderBy, q.order)
        .orderBy('id')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
      filtrado.select((eb) => eb.fn.countAll<number>().as('total')).executeTakeFirst(),
    ]);

    // Resumo real: contagens sobre o conjunto filtrado.
    const resumoReal = await (async () => {
      const [semLoc, semMlb, zerados] = await Promise.all([
        filtrado.where((eb) =>
          eb.or([eb('localizacao_wms', 'is', null), eb('localizacao_wms', '=', '')]),
        )
          .select((eb) => eb.fn.countAll<number>().as('total'))
          .executeTakeFirst(),
        filtrado.where(sql<SqlBool>`cardinality(mlb_ids) = 0`)
          .select((eb) => eb.fn.countAll<number>().as('total'))
          .executeTakeFirst(),
        filtrado.where('saldo_fisico', '=', 0)
          .select((eb) => eb.fn.countAll<number>().as('total'))
          .executeTakeFirst(),
      ]);
      return {
        total: Number(total?.total ?? 0),
        sem_localizacao: Number(semLoc?.total ?? 0),
        sem_mlb: Number(semMlb?.total ?? 0),
        zerados: Number(zerados?.total ?? 0),
      };
    })();

    return {
      items,
      total: Number(total?.total ?? 0),
      page: q.page,
      pageSize: q.pageSize,
      resumo: resumoReal,
    };
  });

  /**
   * Localizações de estoque de um produto.
   *
   * O Bling só guarda UMA posição por produto, mas a operação real precisa de
   * mais: o mesmo produto pode ocupar várias posições. O WMS mantém a lista
   * completa em produto_localizacoes e espelha a principal em
   * produtos.localizacao_wms.
   */
  app.get('/api/produtos/:id/localizacoes', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const produto = await r.db
      .selectFrom('produtos')
      .select('id')
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .executeTakeFirst();
    if (!produto) throw new ApiError(404, 'not_found', 'Produto não encontrado.');

    const posicoes = await r.db
      .selectFrom('produto_localizacoes as p')
      .leftJoin('estoque_bins as b', (join) => join.onRef('b.id', '=', 'p.bin_id')
        .onRef('b.empresa_id', '=', 'p.empresa_id'))
      .selectAll('p').select(['b.codigo as bin_codigo', 'b.nome as bin_nome', 'b.etiqueta as bin_etiqueta', 'b.ordem_coleta as bin_ordem_coleta'])
      .where('p.produto_id', '=', id).where('p.empresa_id', '=', c.empresaId)
      .orderBy('p.principal', 'desc').orderBy('b.ordem_coleta', 'asc')
      .orderBy('p.localizacao', 'asc')
      .execute();

    const depositos = await r.db
      .selectFrom('depositos')
      .select(['id', 'descricao'])
      .where('empresa_id', '=', c.empresaId)
      .execute();
    const nomeDeposito = new Map(depositos.map((d) => [d.id, d.descricao]));

    return {
      localizacoes: posicoes.map((p) => ({
        ...p,
        deposito_nome: p.deposito_id ? (nomeDeposito.get(p.deposito_id) ?? null) : null,
        disponivel: p.quantidade_validada ? Number(p.quantidade ?? 0) - Number(p.quantidade_reservada ?? 0) : null,
      })),
    };
  });

  async function bloquearProduto(trx: Transaction<DB>, empresaId: string, produtoId: string) {
    const produto = await trx
      .selectFrom('produtos')
      .select(['integracao_id', 'localizacao_bling'])
      .where('empresa_id', '=', empresaId)
      .where('id', '=', produtoId)
      .forUpdate()
      .executeTakeFirst();
    if (!produto) throw new ApiError(404, 'not_found', 'Produto não encontrado.');
    return produto;
  }

  async function suprimirReferenciaBling(
    trx: Transaction<DB>, empresaId: string, produtoId: string,
    referencia: string | null, posicao: { localizacao: string; bin_id: string | null; bling_referencia: string | null },
  ) {
    if (!referencia?.trim()) return;
    const normalizar = (texto: string | null | undefined) => texto?.trim().toLowerCase();
    const endereco = posicao.bin_id ? await trx.selectFrom('estoque_bins').select(['codigo', 'etiqueta'])
      .where('empresa_id', '=', empresaId).where('id', '=', posicao.bin_id).executeTakeFirst() : undefined;
    if (![posicao.localizacao, posicao.bling_referencia, endereco?.codigo, endereco?.etiqueta]
      .some(valor => normalizar(valor) === normalizar(referencia))) return;
    await trx.updateTable('produtos').set({ localizacao_bling_ignorada: referencia })
      .where('empresa_id', '=', empresaId).where('id', '=', produtoId).execute();
  }

  async function definirPosicaoPrincipal(
    trx: Transaction<DB>,
    empresaId: string,
    produtoId: string,
    posicao: { id: string; localizacao: string } | undefined,
    agora: Date,
  ) {
    let identificacao = posicao?.localizacao ?? null;
    if (posicao) {
      const principal = sql<boolean>`${sql.ref('id')} = ${posicao.id}`;
      await trx
        .updateTable('produto_localizacoes')
        .set({ principal, atualizado_em: agora })
        .where('empresa_id', '=', empresaId)
        .where('produto_id', '=', produtoId)
        .where('principal', 'is distinct from', principal)
        .execute();
      const endereco = await trx.selectFrom('produto_localizacoes as p')
        .innerJoin('estoque_bins as b', join => join.onRef('b.id', '=', 'p.bin_id').onRef('b.empresa_id', '=', 'p.empresa_id'))
        .select(['b.etiqueta', 'b.codigo']).where('p.empresa_id', '=', empresaId).where('p.id', '=', posicao.id).executeTakeFirst();
      identificacao = endereco?.etiqueta ?? endereco?.codigo ?? identificacao;
    }
    await trx
      .updateTable('produtos')
      .set({ localizacao_wms: identificacao, localizacao_wms_assumida: true, atualizado_em: agora })
      .where('empresa_id', '=', empresaId)
      .where('id', '=', produtoId)
      .execute();
  }

  /** Adiciona ou atualiza uma posição de estoque de um produto. */
  app.post('/api/produtos/:id/localizacoes', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z
      .object({
        posicaoId: z.string().uuid().optional(),
        bin_id: z.uuid().optional(),
        localizacao: z.string().trim().max(120).optional(),
        deposito_id: z.string().uuid().nullish(),
        quantidade: z.coerce.number().nonnegative().optional(),
        quantidade_reservada: z.coerce.number().nonnegative().optional(),
        principal: z.boolean().default(false),
        observacao: z.string().trim().max(500).nullish(),
      })
      .parse(req.body);

    return r.db.transaction().execute(async (trx) => {
      const produto = await bloquearProduto(trx, empresaId, id);
      const agora = new Date();
      const posicoes = trx
        .selectFrom('produto_localizacoes')
        .where('empresa_id', '=', empresaId)
        .where('produto_id', '=', id);
      const bin = b.bin_id
        ? await trx.selectFrom('estoque_bins as bin')
          .innerJoin('estoque_locais as local', (join) => join.onRef('local.id', '=', 'bin.local_id')
            .onRef('local.empresa_id', '=', 'bin.empresa_id'))
          .select(['bin.id', 'bin.codigo'])
          .where('bin.id', '=', b.bin_id).where('bin.empresa_id', '=', empresaId)
          .where('bin.ativo', '=', true).where('local.ativo', '=', true)
          .executeTakeFirst()
        : undefined;
      if (b.bin_id && !bin) throw new ApiError(404, 'estoque_localizacao', 'Localização ativa não encontrada.');
      const posicao = b.posicaoId ? await posicoes.selectAll().where('id', '=', b.posicaoId).executeTakeFirst() : undefined;
      if (b.posicaoId && !posicao) throw new ApiError(404, 'not_found', 'Posição não encontrada.');
      const trocando = Boolean(posicao && bin && posicao.bin_id && posicao.bin_id !== bin.id);
      const vinculando = Boolean(posicao && bin && !posicao.bin_id);
      if (posicao && trocando && (Number(posicao.quantidade) !== 0 || Number(posicao.quantidade_reservada) !== 0)) {
        throw new ApiError(409, 'posicao_com_estoque', 'Transfira o saldo e libere as reservas antes de trocar a localização.');
      }
      if (posicao && bin && (trocando || vinculando)) {
        const destinoOcupado = await posicoes.select('id').where('id', '<>', posicao.id)
          .where(eb => eb.or([eb('bin_id', '=', bin.id), eb.and([eb('localizacao', '=', bin.codigo), eb('deposito_id', 'is', null)])])).executeTakeFirst();
        if (destinoOcupado) throw new ApiError(409, 'localizacao_vinculada', 'O produto já está vinculado a essa localização.');
        if (trocando) await suprimirReferenciaBling(trx, empresaId, id, produto.localizacao_bling, posicao);
      }

      const localizacao = trocando ? bin?.codigo : (posicao?.localizacao ?? bin?.codigo ?? b.localizacao);
      if (!localizacao) {
        throw new ApiError(400, 'localizacao_obrigatoria', 'Informe a localização.');
      }
      const depositoId = trocando ? null : (posicao ? posicao.deposito_id : bin ? null : (b.deposito_id ?? null));
      if (depositoId) {
        const deposito = await trx
          .selectFrom('depositos')
          .select('id')
          .where('empresa_id', '=', empresaId)
          .where('id', '=', depositoId)
          .executeTakeFirst();
        if (!deposito) throw new ApiError(404, 'not_found', 'Depósito não encontrado.');
      }

      const existentes = posicoes.select(['id', 'quantidade', 'quantidade_reservada', 'quantidade_validada', 'observacao', 'principal', 'origem']);
      const porEnderecoLegado = existentes.where('localizacao', '=', localizacao)
        .where('deposito_id', depositoId ? '=' : 'is', depositoId);
      const existente = posicao ?? (bin
        ? await existentes.where('bin_id', '=', bin.id).executeTakeFirst()
        : await porEnderecoLegado.where('bin_id', 'is', null).executeTakeFirst());
      if (bin && !existente && await porEnderecoLegado.executeTakeFirst()) {
        throw new ApiError(409, 'estoque_localizacao_legada', 'Vincule a localização na posição existente para preservar o saldo atual.');
      }
      const quantidadeAnterior = Number(existente?.quantidade ?? 0);
      const reservadaAnterior = Number(existente?.quantidade_reservada ?? 0);
      const quantidade = b.quantidade ?? quantidadeAnterior;
      const reservada = b.quantidade_reservada ?? reservadaAnterior;
      if (reservada > quantidade) {
        throw new ApiError(
          409,
          'quantidade_reservada_excedida',
          'A quantidade da posição precisa cobrir o total reservado.',
        );
      }

      const valores = {
        quantidade,
        quantidade_reservada: reservada,
        quantidade_validada: b.quantidade !== undefined || (existente?.quantidade_validada ?? false),
        observacao: b.observacao === undefined ? (existente?.observacao ?? null) : b.observacao,
        atualizado_em: agora,
        origem: trocando ? 'wms' : (existente?.origem ?? 'wms'),
      };

      let posicaoId = existente?.id;
      if (posicaoId) {
        await trx
          .updateTable('produto_localizacoes')
          .set({ ...valores, ...((trocando || vinculando) && bin ? { bin_id: bin.id } : {}),
            ...(trocando ? { localizacao, deposito_id: depositoId, bling_referencia: null } : {}) })
          .where('empresa_id', '=', empresaId)
          .where('produto_id', '=', id)
          .where('id', '=', posicaoId)
          .execute();
      } else {
        const criada = await trx
          .insertInto('produto_localizacoes')
          .values({
            ...valores,
            empresa_id: empresaId,
            produto_id: id,
            integracao_id: produto.integracao_id,
            deposito_id: depositoId,
            bin_id: bin?.id ?? null,
            localizacao,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        posicaoId = criada.id;
      }

      const principal =
        !b.principal && !existente?.principal
          ? await posicoes.select('id').where('principal', '=', true).executeTakeFirst()
          : undefined;
      if (!principal) {
        await definirPosicaoPrincipal(trx, empresaId, id, { id: posicaoId, localizacao }, agora);
      }

      const ajusteQuantidade = quantidade - quantidadeAnterior;
      const ajusteReserva = reservada - reservadaAnterior;
      if (ajusteQuantidade !== 0 || ajusteReserva !== 0) {
        const movimentos = [];
        const base = {
          empresa_id: empresaId,
          integracao_id: produto.integracao_id,
          produto_id: id,
          localizacao_id: posicaoId,
          deposito_id: depositoId,
          localizacao_destino: localizacao,
          saldo_resultante: quantidade,
          observacao: valores.observacao ?? 'Ajuste manual de localização',
          origem: 'wms',
        };
        if (ajusteQuantidade !== 0) {
          movimentos.push({
            ...base,
            tipo: 'ajuste',
            quantidade: sql<number>`${quantidade}::numeric - ${quantidadeAnterior}::numeric`,
          });
        }
        if (ajusteReserva !== 0) {
          movimentos.push({
            ...base,
            tipo: ajusteReserva > 0 ? 'reserva' : 'liberacao',
            quantidade: sql<number>`abs(${reservada}::numeric - ${reservadaAnterior}::numeric)`,
          });
        }
        await trx.insertInto('estoque_movimentos').values(movimentos).execute();
      }

      return { ok: true, id: posicaoId };
    });
  });

  /** Remove uma posição sem saldo ou reserva. */
  app.delete('/api/produtos/:id/localizacoes/:posicaoId', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id, posicaoId } = z
      .object({ id: z.string().uuid(), posicaoId: z.string().uuid() })
      .parse(req.params);

    return r.db.transaction().execute(async (trx) => {
      const produto = await bloquearProduto(trx, empresaId, id);
      const posicoes = trx
        .selectFrom('produto_localizacoes')
        .where('empresa_id', '=', empresaId)
        .where('produto_id', '=', id);
      const posicao = await posicoes
        .select(['principal', 'quantidade', 'quantidade_reservada', 'localizacao', 'bin_id', 'bling_referencia'])
        .where('id', '=', posicaoId)
        .executeTakeFirst();
      if (!posicao) throw new ApiError(404, 'not_found', 'Localização não encontrada.');
      if (Number(posicao.quantidade) !== 0 || Number(posicao.quantidade_reservada) !== 0) {
        throw new ApiError(
          409,
          'posicao_com_estoque',
          'Transfira o saldo e libere as reservas antes de remover a posição.',
        );
      }

      await suprimirReferenciaBling(trx, empresaId, id, produto.localizacao_bling, posicao);
      await trx
        .deleteFrom('produto_localizacoes')
        .where('empresa_id', '=', empresaId)
        .where('produto_id', '=', id)
        .where('id', '=', posicaoId)
        .execute();

      if (posicao.principal) {
        const outra = await posicoes
          .select(['id', 'localizacao'])
          .orderBy('principal', 'desc')
          .orderBy('localizacao')
          .orderBy('id')
          .executeTakeFirst();
        await definirPosicaoPrincipal(trx, empresaId, id, outra, new Date());
      }
      return { ok: true };
    });
  });

  /** Imagens do produto (todas, não só a principal). */
  app.get('/api/produtos/:id/imagens', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const imagens = await r.db
      .selectFrom('produto_imagens')
      .selectAll()
      .where('produto_id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .orderBy('principal', 'desc')
      .orderBy('ordem', 'asc')
      .execute();
    return {
      imagens: imagens.map(({ url_armazenada, url, url_miniatura, ...imagem }) => ({
        ...imagem,
        url: url_armazenada ?? url,
        url_miniatura: url_armazenada ?? url_miniatura,
      })),
    };
  });

  /** Movimentações de estoque de um produto (histórico). */
  app.get('/api/produtos/:id/movimentos', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { limite } = z.object({ limite: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    const movimentos = await r.db
      .selectFrom('estoque_movimentos')
      .selectAll()
      .where('produto_id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .orderBy('criado_em', 'desc')
      .limit(limite)
      .execute();
    return { movimentos };
  });

  /** Anúncios do Mercado Livre vinculados a um produto. */
  app.get('/api/produtos/:id/anuncios', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const anuncios = await r.db
      .selectFrom('mlb_sku_map')
      .selectAll()
      .where('produto_id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .orderBy('mlb_id', 'asc')
      .execute();
    return { anuncios };
  });

  app.get('/api/produtos/:id', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const produto = await r.db
      .selectFrom('produtos')
      .selectAll()
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .executeTakeFirst();
    if (!produto) throw new ApiError(404, 'not_found', 'Produto não encontrado.');
    if (!produto.integracao_id || !produto.id_bling) return { ...produto, variacoes: [], produto_pai: null };
    const relacionados = r.db.selectFrom('produtos')
      .select(['id', 'codigo', 'nome', 'nome_variacao_bling'])
      .where('empresa_id', '=', c.empresaId)
      .where('integracao_id', '=', produto.integracao_id);
    const [variacoes, pai] = await Promise.all([
      produto.formato === 'V' ? relacionados.where('id_bling_produto_pai', '=', produto.id_bling)
        .where('excluido_bling_em', 'is', null).orderBy('ordem_variacao_bling', 'asc')
        .orderBy('codigo', 'asc').execute() : [],
      produto.id_bling_produto_pai ? relacionados.where('id_bling', '=', produto.id_bling_produto_pai)
        .executeTakeFirst() : null,
    ]);
    return { ...produto, variacoes, produto_pai: pai ?? null };
  });

  app.patch('/api/produtos/:id', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        modo_separacao: z.enum(['unidade', 'kit', 'medida']).optional(),
        // Aceita null: o campo é limpo quando o modo não é "medida". Sem isso,
        // o PATCH devolvia 400 e NADA era salvo.
        orientacao_medida: z.string().trim().max(500).nullish(),
        nome: z.string().trim().min(1).max(200).optional(),
        codigo: z.string().trim().min(1).max(100).optional(),
        gtin: z.string().trim().max(50).nullish(),
        unidade: z.string().trim().max(20).nullish(),
      })
      .parse(req.body);
    return r.db.transaction().execute(async (trx) => {
      const produto = await bloquearProduto(trx, c.empresaId, id);
      if (produto.integracao_id && (body.nome !== undefined || body.codigo !== undefined
        || body.gtin !== undefined || body.unidade !== undefined)) {
        throw new ApiError(409, 'cadastro_bling', 'Altere os dados cadastrais deste produto no Bling.');
      }
      const atualizado = await trx.updateTable('produtos')
        .set({ ...body, atualizado_em: new Date() })
        .where('id', '=', id).where('empresa_id', '=', c.empresaId)
        .returningAll().executeTakeFirstOrThrow();
      await trx.insertInto('auditoria').values({
        empresa_id: c.empresaId,
        usuario_id: c.userId,
        acao: 'produto.atualizado',
        entidade_tipo: 'produto',
        entidade_id: id,
        metadados: { campos: Object.keys(body) },
      }).execute();
      return atualizado;
    });
  });

  app.get('/api/produtos/:id/estrutura', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const comps = await r.db.selectFrom('produto_composicoes as pc')
      .innerJoin('produtos as pai', 'pai.id', 'pc.produto_pai_id')
      .selectAll('pc').where('pc.produto_pai_id', '=', id).where('pai.empresa_id', '=', c.empresaId).execute();
    const ids = comps.map(({ componente_id }) => componente_id);
    const produtos = ids.length ? await r.db.selectFrom('produtos')
      .select(['id', 'codigo', 'nome', 'formato', 'situacao', 'imagem_url'])
      .where('empresa_id', '=', c.empresaId).where('id', 'in', ids).execute() : [];
    return { componentes: comps, produtos };
  });

  app.get('/api/produtos/:id/saldo', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const saldo = await r.db.selectFrom('produtos').select(['codigo', 'saldo_fisico', 'saldo_virtual', 'localizacao_wms']).where('id', '=', id).where('empresa_id', '=', c.empresaId).executeTakeFirst();
    if (!saldo) throw new ApiError(404, 'not_found', 'Produto não encontrado.');
    return saldo;
  });

  app.get('/api/mlb-sku', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db.selectFrom('mlb_sku_map').selectAll().where('empresa_id', '=', c.empresaId).execute();
    return rows;
  });
}
