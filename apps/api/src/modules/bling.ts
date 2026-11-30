import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireEmpresa, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';
import { decryptSecret, encryptSecret } from '@wms/db';

const connectSchema = z.object({
  /** Nome da conexão: identifica a unidade (ex.: Nadel CNC, Nadel Pneumática). */
  nome: z.string().trim().min(1).max(80),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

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
    const removida = await r.db
      .deleteFrom('integracao_bling')
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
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
    const b = connectSchema.parse(req.body);
    const redirectUri = new URL('/api/integrations/bling/callback', r.env.APP_URL).href;

    // Valida as credenciais antes de salvar: o Bling responde invalid_client quando
    // client_id e client_secret estão trocados ou incorretos. Sem esta checagem o
    // sistema aceitaria credenciais inválidas e só falharia depois, no callback.
    const basicAuth = Buffer.from(`${b.client_id}:${b.client_secret}`).toString('base64');
    const validacao = await fetch('https://api.bling.com.br/Api/v3/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: '1.0',
        Authorization: `Basic ${basicAuth}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: 'validacao' }),
    });
    if (!validacao.ok) {
      const corpo = await validacao.text();
      let mensagem = corpo.slice(0, 300);
      try {
        const erro = JSON.parse(corpo) as { error?: { description?: string; message?: string } };
        mensagem = erro.error?.description ?? erro.error?.message ?? mensagem;
      } catch {
        /* mantém o corpo bruto */
      }
      // invalid_grant significa credenciais válidas: só o código de autorização é inválido.
      const credenciaisOk = /invalid_grant/i.test(corpo);
      if (!credenciaisOk)
        throw new ApiError(
          400,
          'credenciais_invalidas',
          `O Bling recusou o Client ID ou o Client Secret. Verifique se não foram trocados. (${mensagem})`,
        );
    }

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
    if (existente) {
      integracaoId = existente.id;
      await r.db
        .updateTable('integracao_bling')
        .set({
          client_id: b.client_id,
          encrypted_client_secret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
          atualizado_em: agora,
        })
        .where('id', '=', existente.id)
        .execute();
    } else {
      const criada = await r.db
        .insertInto('integracao_bling')
        .values({
          empresa_id: c.empresaId,
          nome: b.nome,
          client_id: b.client_id,
          encrypted_client_secret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
          atualizado_em: agora,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      integracaoId = criada.id;
    }

    // O state leva o id da integração e o client_id (base64) para que o callback
    // funcione mesmo sem cookie de sessão (o navegador pode não enviar o cookie
    // ao voltar do Bling) e ainda assim saiba qual empresa e credencial usar.
    const state = Buffer.from(
      JSON.stringify({ integracaoId: integracaoId, clientId: b.client_id }),
    ).toString('base64url');

    const url = new URL('https://www.bling.com.br/Api/v3/oauth/authorize');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', b.client_id);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return { authorizeUrl: url.toString(), redirectUri };
  });

  app.get('/api/integrations/bling/callback', async (req) => {
    const query = z.object({ code: z.string(), state: z.string().optional() }).parse(req.query);

    // O state carrega { integracaoId, clientId } em base64url. Usamos a integração
    // para recuperar empresa e credencial: assim o callback funciona mesmo sem
    // cookie de sessão (o navegador pode não enviá-lo ao voltar do Bling).
    const state = z
      .object({ integracaoId: z.string().uuid(), clientId: z.string().min(1) })
      .parse(
        JSON.parse(
          Buffer.from(query.state ?? '', 'base64url').toString('utf8') || '{}',
        ) as unknown,
      );

    const existente = await r.db
      .selectFrom('integracao_bling')
      .selectAll()
      .where('id', '=', state.integracaoId)
      .executeTakeFirst();
    if (!existente || !existente.encrypted_client_secret) {
      throw new ApiError(400, 'integracao_nao_encontrada', 'Integração Bling não encontrada. Conecte novamente.');
    }
    const empresaId = existente.empresa_id;
    const clientId = state.clientId;

    const clientSecret = decryptSecret(existente.encrypted_client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY);

    const redirectUri = new URL('/api/integrations/bling/callback', r.env.APP_URL).href;

    // Troca o código por access_token usando Basic Auth (client_id:client_secret no cabeçalho).
    const tokenUrl = new URL('https://api.bling.com.br/Api/v3/oauth/token');
    const params = new URLSearchParams();
    params.set('grant_type', 'authorization_code');
    params.set('code', query.code);
    params.set('redirect_uri', redirectUri);

    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    const tokenResponse = await fetch(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: '1.0',
        Authorization: `Basic ${basicAuth}`,
      },
      body: params,
    });

    if (!tokenResponse.ok) {
      const errorText = await tokenResponse.text();
      // Registra a falha para aparecer na tela de integrações.
      await r.db
        .insertInto('sincronizacao_log')
        .values({
          empresa_id: empresaId,
          provedor: 'bling',
          tipo: 'oauth',
          status: 'erro',
          erro: `Troca de código por token falhou (HTTP ${tokenResponse.status}): ${errorText.slice(0, 500)}`,
        })
        .execute()
        .catch(() => undefined);
      throw new ApiError(
        400,
        'oauth_error',
        `O Bling recusou a troca do código (HTTP ${tokenResponse.status}). ${errorText.slice(0, 300)}`,
      );
    }

    const tokenData = (await tokenResponse.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    const accessToken: string = tokenData.access_token ?? '';
    const refreshToken: string | null = tokenData.refresh_token ?? null;

    if (!accessToken) throw new ApiError(400, 'oauth_error', 'Access token não retornado pelo Bling.');

    // Busca dados básicos da empresa no Bling para armazenar company_id
    let empresaBlingId: string | null = null;
    let empresaBlingNome: string | null = null;
    try {
      const empresaBling = await fetch('https://api.bling.com.br/Api/v3/empresas/me/dados-basicos', {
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
    } catch {
      // Ignora falha ao buscar empresa, continua sem company_id
    }

    const agora = new Date();

    await r.db
      .updateTable('integracao_bling')
      .set({
        encrypted_access_token: encryptSecret(accessToken, r.env.CREDENTIALS_ENCRYPTION_KEY),
        encrypted_refresh_token: refreshToken
          ? encryptSecret(refreshToken, r.env.CREDENTIALS_ENCRYPTION_KEY)
          : existente.encrypted_refresh_token,
        empresa_bling_id: empresaBlingId,
        empresa_bling_nome: empresaBlingNome,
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
    const job = await r.queues['wms-sync-bling'].add(
      'sync',
      { empresaId, integracaoId: state.integracaoId },
      { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
    );

    return new Response(
      `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Bling conectado</title></head>
<body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center">
  <h2>✅ Bling conectado com sucesso!</h2>
  <p>Conexão <strong>${existente.nome}</strong>${empresaBlingNome ? ` (${empresaBlingNome})` : ''} autorizada.</p>
  <p>A sincronização de produtos, kits, estoque e anúncios Mercado Livre foi iniciada automaticamente.</p>
  <p>Job de sincronização: <code>${job.id}</code></p>
  <p><a href="/_app/settings/integracao">Ver o status da sincronização</a></p>
</body>
</html>`,
      {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    );
  });

  /**
   * Diagnóstico: testa a credencial chamando a API do Bling e devolve o motivo
   * exato de qualquer falha. É o que o operador usa para descobrir por que
   * a sincronização não traz produtos.
   */
  app.post('/api/integrations/bling/diagnostico', async (req) => {
    const c = requireAdmin(req.ctx);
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

    const clientSecret = decryptSecret(row.encrypted_client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY);
    const accessToken = decryptSecret(row.encrypted_access_token, r.env.CREDENTIALS_ENCRYPTION_KEY);
    const basicAuth = Buffer.from(`${row.client_id}:${clientSecret}`).toString('base64');

    const blingHeaders = {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    };

    // 1) Testa o access_token atual
    const empresaResponse = await fetch('https://api.bling.com.br/Api/v3/empresas/me/dados-basicos', {
      headers: blingHeaders,
    });

    // 2) Testa a listagem de produtos (o que a sincronização usa)
    const produtosResponse = await fetch(
      'https://api.bling.com.br/Api/v3/produtos?pagina=1&limite=1&criterio=5',
      { headers: blingHeaders },
    );
    const produtosTexto = await produtosResponse.text();

    const diagnostico: Record<string, unknown> = {
      conexao: row.nome,
      access_token_valido: empresaResponse.ok,
      empresa_status: empresaResponse.status,
      produtos_status: produtosResponse.status,
      produtos_retorno: produtosTexto.slice(0, 300),
      empresa_retorno: await empresaResponse.text().then((t) => t.slice(0, 300)),
    };

    // 3) Testa os demais endpoints da sincronização. Sem isso, uma falha em
    // canais de venda / anúncios / saldos aparece só como "0 anúncios" na tela.
    const testar = async (nome: string, url: string) => {
      try {
        const resposta = await fetch(url, { headers: blingHeaders });
        const texto = await resposta.text();
        diagnostico[`${nome}_status`] = resposta.status;
        diagnostico[`${nome}_retorno`] = texto.slice(0, 400);
        return { status: resposta.status, texto };
      } catch (error) {
        diagnostico[`${nome}_status`] = 'erro';
        diagnostico[`${nome}_retorno`] = error instanceof Error ? error.message : String(error);
        return { status: 0, texto: '' };
      }
    };

    await testar('depositos', 'https://api.bling.com.br/Api/v3/depositos?limite=1');

    const canais = await testar(
      'canais_venda',
      'https://api.bling.com.br/Api/v3/canais-venda?pagina=1&limite=100',
    );
    // O /anuncios exige idLoja: usamos a primeira loja Mercado Livre encontrada.
    let idLoja: number | undefined;
    try {
      const lista = JSON.parse(canais.texto) as {
        data?: { id?: number; tipo?: string; descricao?: string; situacao?: number }[];
      };
      idLoja = lista.data?.find((canal) => {
        const alvo = `${canal.tipo ?? ''}${canal.descricao ?? ''}`.toLowerCase().replace(/\s+/g, '');
        return alvo.includes('mercadolivre') && canal.situacao !== 2;
      })?.id;
    } catch {
      /* resposta inesperada: segue sem idLoja */
    }
    diagnostico['id_loja_mercadolivre'] = idLoja ?? null;

    if (idLoja) {
      await testar(
        'anuncios',
        `https://api.bling.com.br/Api/v3/anuncios?tipoIntegracao=MercadoLivre&idLoja=${idLoja}&pagina=1&limite=2`,
      );
    } else {
      diagnostico['anuncios_status'] = 'pulado (nenhuma loja Mercado Livre encontrada)';
    }

    // Um produto real do catálogo para testar saldos e estrutura de kit.
    try {
      const lista = JSON.parse(produtosTexto) as { data?: { id?: number }[] };
      const produtoId = lista.data?.[0]?.id;
      if (produtoId) {
        await testar(
          'saldos',
          `https://api.bling.com.br/Api/v3/estoques/saldos?idsProdutos[]=${produtoId}`,
        );
        await testar('estrutura', `https://api.bling.com.br/Api/v3/produtos/estruturas/${produtoId}`);
      }
    } catch {
      /* sem id de produto para testar */
    }

    // 4) Se o token expirou, tenta renovar
    if (!empresaResponse.ok && empresaResponse.status === 401) {
      const refreshResponse = await fetch('https://api.bling.com.br/Api/v3/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: '1.0',
          Authorization: `Basic ${basicAuth}`,
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: decryptSecret(
            row.encrypted_refresh_token ?? '',
            r.env.CREDENTIALS_ENCRYPTION_KEY,
          ),
        }),
      });
      diagnostico['renovacao_status'] = refreshResponse.status;
      diagnostico['renovacao_retorno'] = await refreshResponse.text().then((t) => t.slice(0, 300));
    }

    return diagnostico;
  });

  /**
   * Sincroniza uma conexão Bling (ou todas, quando não se informa a conexão).
   * Cada unidade da Nadel tem o seu próprio catálogo, então a sincronização
   * é escopada por conexão.
   */
  app.post('/api/integrations/bling/sync', async (req) => {
    const c = requireAdmin(req.ctx);
    const { integracaoId } = z
      .object({ integracaoId: z.string().uuid().optional() })
      .parse(req.body ?? {});

    const conexoes = integracaoId
      ? await r.db
          .selectFrom('integracao_bling')
          .select(['id', 'nome'])
          .where('id', '=', integracaoId)
          .where('empresa_id', '=', c.empresaId)
          .execute()
      : await r.db
          .selectFrom('integracao_bling')
          .select(['id', 'nome'])
          .where('empresa_id', '=', c.empresaId)
          .where('encrypted_access_token', 'is not', null)
          .execute();

    if (!conexoes.length)
      throw new ApiError(404, 'nao_integrado', 'Nenhuma conexão Bling autorizada para sincronizar.');

    const jobs: { integracaoId: string; nome: string; jobId: string | null }[] = [];
    for (const conexao of conexoes) {
      const job = await r.queues['wms-sync-bling'].add(
        'sync',
        { empresaId: c.empresaId, integracaoId: conexao.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
      );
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

  /**
   * Listagem de produtos com filtros, ordenação e paginação.
   *
   * A busca cobre SKU, descrição, código de barras e MLB — o operador digita
   * qualquer um deles e encontra o produto. Os filtros de estoque e de
   * localização respondem ao que a operação precisa achar rápido: "o que está
   * sem bin" e "o que está disponível".
   */
  app.get('/api/produtos', async (req) => {
    const c = requireEmpresa(req.ctx);
    const q = z
      .object({
        page: z.coerce.number().min(1).default(1),
        pageSize: z.coerce.number().min(1).max(200).default(50),
        /** Busca global: SKU, descrição, GTIN ou MLB. */
        search: z.string().trim().optional(),
        /** Conexão Bling (unidade) do catálogo. */
        integracaoId: z.string().uuid().optional(),
        /** 'A' ativo | 'I' inativo | 'todos'. */
        situacao: z.enum(['A', 'I', 'todos']).default('todos'),
        /** Filtro por posição de estoque. */
        localizacao: z.string().trim().optional(),
        /** 'com' só os que têm bin | 'sem' só os que não têm. */
        localizacaoStatus: z.enum(['com', 'sem']).optional(),
        /** Disponibilidade de estoque. */
        disponibilidade: z.enum(['disponivel', 'zerado', 'reservado']).optional(),
        /** 'com' só os que têm MLB vinculado | 'sem' os que não têm. */
        mlb: z.enum(['com', 'sem']).optional(),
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

    const filtros = (eb: any) => {
      const condicoes: any[] = [];
      if (q.search) {
        const termo = `%${q.search.toLowerCase()}%`;
        condicoes.push(
          eb.or([
            eb('codigo', 'ilike', termo),
            eb('nome', 'ilike', termo),
            eb('gtin', 'ilike', termo),
            eb('mlb_ids', 'any', eb('array', eb.ref('mlb_ids'), 'cs', eb.val(termo.replace(/%/g, '')))),
          ]),
        );
      }
      if (q.situacao !== 'todos') condicoes.push(eb('situacao', '=', q.situacao));
      if (q.formato) condicoes.push(eb('formato', '=', q.formato));
      if (q.modo) condicoes.push(eb('modo_separacao', '=', q.modo));
      if (q.localizacao)
        condicoes.push(eb('localizacao_wms', 'ilike', `%${q.localizacao}%`));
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
        condicoes.push(
          eb('saldo_fisico', '>', eb.ref('saldo_virtual')),
        );
      if (q.disponibilidade === 'zerado')
        condicoes.push(eb('saldo_fisico', '=', 0));
      if (q.disponibilidade === 'reservado')
        condicoes.push(
          eb('saldo_virtual', '>', 0),
          eb('saldo_fisico', '<=', eb.ref('saldo_virtual')),
        );
      if (q.mlb === 'com') condicoes.push(eb('mlb_ids', '!=', []));
      if (q.mlb === 'sem') condicoes.push(eb('mlb_ids', '=', []));
      return condicoes.length ? eb.and(condicoes) : undefined;
    };

    const filtrado = porConexao.where((eb) => filtros(eb));

    // Disponível = físico - reservado.
    const disponivel = (eb: any) => eb('saldo_fisico', '-', eb.ref('saldo_virtual'));

    const ordenacao =
      q.orderBy === 'saldo_disponivel'
        ? (eb2: any) => disponivel(eb2)
        : (eb2: any) => eb2.ref(q.orderBy);

    const [items, total] = await Promise.all([
      filtrado
        .selectAll()
        .orderBy(ordenacao as never, q.order)
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
      filtrado.select((eb) => eb.fn.countAll<number>().as('total')).executeTakeFirst(),
    ]);

    // Resumo real: contagens sobre o conjunto filtrado.
    const resumoReal = await (async () => {
      const baseResumo = r.db.selectFrom('produtos').where('empresa_id', '=', c.empresaId);
      const comFiltro = (extra: any) =>
        (q.integracaoId
          ? baseResumo.where('integracao_id', '=', q.integracaoId)
          : baseResumo
        ).where((eb: any) => {
          const conds = filtros(eb);
          return conds && extra ? eb.and([conds, extra]) : (conds ?? extra);
        });
      const [semLoc, semMlb, zerados] = await Promise.all([
        comFiltro((eb: any) =>
          eb.or([eb('localizacao_wms', 'is', null), eb('localizacao_wms', '=', '')]),
        )
          .select((eb) => eb.fn.countAll<number>().as('total'))
          .executeTakeFirst(),
        comFiltro((eb: any) => eb('mlb_ids', '=', eb.val([])))
          .select((eb) => eb.fn.countAll<number>().as('total'))
          .executeTakeFirst(),
        comFiltro((eb: any) => eb('saldo_fisico', '=', 0))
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
      .selectFrom('produto_localizacoes')
      .selectAll()
      .where('produto_id', '=', id)
      .orderBy('principal', 'desc')
      .orderBy('localizacao', 'asc')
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
        disponivel: Number(p.quantidade ?? 0) - Number(p.quantidade_reservada ?? 0),
      })),
    };
  });

  /** Adiciona ou atualiza uma posição de estoque de um produto. */
  app.post('/api/produtos/:id/localizacoes', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z
      .object({
        /** Para marcar uma posição existente como principal. */
        posicaoId: z.string().uuid().optional(),
        localizacao: z.string().trim().max(120).optional(),
        deposito_id: z.string().uuid().nullish(),
        quantidade: z.coerce.number().nonnegative().default(0),
        quantidade_reservada: z.coerce.number().nonnegative().default(0),
        principal: z.boolean().default(false),
        observacao: z.string().trim().max(500).nullish(),
      })
      .parse(req.body);

    // Marcar uma posição existente como principal.
    if (b.posicaoId) {
      const posicao = await r.db
        .selectFrom('produto_localizacoes')
        .select(['id', 'localizacao', 'produto_id'])
        .where('id', '=', b.posicaoId)
        .where('produto_id', '=', id)
        .executeTakeFirst();
      if (!posicao) throw new ApiError(404, 'not_found', 'Posição não encontrada.');
      await r.db
        .updateTable('produto_localizacoes')
        .set({ principal: false, atualizado_em: new Date() })
        .where('produto_id', '=', id)
        .execute();
      await r.db
        .updateTable('produto_localizacoes')
        .set({ principal: true, atualizado_em: new Date() })
        .where('id', '=', posicao.id)
        .execute();
      await r.db
        .updateTable('produtos')
        .set({ localizacao_wms: posicao.localizacao, atualizado_em: new Date() })
        .where('id', '=', id)
        .execute();
      return { ok: true, id: posicao.id };
    }

    if (!b.localizacao?.trim())
      throw new ApiError(400, 'localizacao_obrigatoria', 'Informe a localização.');

    const produto = await r.db
      .selectFrom('produtos')
      .select(['id', 'empresa_id', 'integracao_id'])
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .executeTakeFirst();
    if (!produto) throw new ApiError(404, 'not_found', 'Produto não encontrado.');

    const existente = await r.db
      .selectFrom('produto_localizacoes')
      .select('id')
      .where('produto_id', '=', id)
      .where('localizacao', '=', b.localizacao)
      .where('deposito_id', 'is', b.deposito_id ?? null)
      .executeTakeFirst();

    let posicaoId: string;
    if (existente) {
      posicaoId = existente.id;
      await r.db
        .updateTable('produto_localizacoes')
        .set({
          quantidade: b.quantidade,
          quantidade_reservada: b.quantidade_reservada,
          observacao: b.observacao ?? null,
          principal: b.principal,
          atualizado_em: new Date(),
        })
        .where('id', '=', existente.id)
        .execute();
    } else {
      const criada = await r.db
        .insertInto('produto_localizacoes')
        .values({
          empresa_id: c.empresaId,
          produto_id: id,
          integracao_id: produto.integracao_id ?? null,
          deposito_id: b.deposito_id ?? null,
          localizacao: b.localizacao,
          quantidade: b.quantidade,
          quantidade_reservada: b.quantidade_reservada,
          principal: b.principal,
          observacao: b.observacao ?? null,
          origem: 'wms',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      posicaoId = criada.id;
    }

    // "Principal" é a posição mostrada como Localização WMS.
    if (b.principal) {
      await r.db
        .updateTable('produto_localizacoes')
        .set({ principal: false, atualizado_em: new Date() })
        .where('produto_id', '=', id)
        .where('id', '!=', posicaoId)
        .execute();
      await r.db
        .updateTable('produtos')
        .set({ localizacao_wms: b.localizacao, atualizado_em: new Date() })
        .where('id', '=', id)
        .execute();
    }

    // Movimentação: toda alteração de quantidade fica registrada.
    await r.db
      .insertInto('estoque_movimentos')
      .values({
        empresa_id: c.empresaId,
        integracao_id: produto.integracao_id ?? null,
        produto_id: id,
        localizacao_id: posicaoId,
        deposito_id: b.deposito_id ?? null,
        tipo: 'ajuste',
        localizacao_destino: b.localizacao,
        quantidade: b.quantidade,
        saldo_resultante: b.quantidade,
        observacao: b.observacao ?? 'Ajuste manual de localização',
        origem: 'wms',
      })
      .execute();

    return { ok: true, id: posicaoId };
  });

  /** Remove uma posição de estoque. */
  app.delete('/api/produtos/:id/localizacoes/:posicaoId', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id, posicaoId } = z
      .object({ id: z.string().uuid(), posicaoId: z.string().uuid() })
      .parse(req.params);

    const posicao = await r.db
      .selectFrom('produto_localizacoes')
      .selectAll()
      .where('id', '=', posicaoId)
      .where('produto_id', '=', id)
      .executeTakeFirst();
    if (!posicao) throw new ApiError(404, 'not_found', 'Localização não encontrada.');

    await r.db.deleteFrom('produto_localizacoes').where('id', '=', posicaoId).execute();

    // Se era a principal, outra posição assume.
    if (posicao.principal) {
      const outra = await r.db
        .selectFrom('produto_localizacoes')
        .select(['id', 'localizacao'])
        .where('produto_id', '=', id)
        .orderBy('localizacao', 'asc')
        .executeTakeFirst();
      await r.db
        .updateTable('produtos')
        .set({ localizacao_wms: outra?.localizacao ?? null, atualizado_em: new Date() })
        .where('id', '=', id)
        .execute();
      if (outra) {
        await r.db
          .updateTable('produto_localizacoes')
          .set({ principal: true, atualizado_em: new Date() })
          .where('id', '=', outra.id)
          .execute();
      }
    }
    return { ok: true };
  });

  /** Imagens do produto (todas, não só a principal). */
  app.get('/api/produtos/:id/imagens', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const imagens = await r.db
      .selectFrom('produto_imagens')
      .selectAll()
      .where('produto_id', '=', id)
      .orderBy('principal', 'desc')
      .orderBy('ordem', 'asc')
      .execute();
    return { imagens };
  });

  /** Movimentações de estoque de um produto (histórico). */
  app.get('/api/produtos/:id/movimentos', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { limite } = z.object({ limite: z.coerce.number().default(50) }).parse(req.query);
    const movimentos = await r.db
      .selectFrom('estoque_movimentos')
      .selectAll()
      .where('produto_id', '=', id)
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
    return produto;
  });

  app.patch('/api/produtos/:id', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        localizacao_wms: z.string().trim().max(120).nullish(),
        modo_separacao: z.enum(['unidade', 'kit', 'medida']).optional(),
        // Aceita null: o campo é limpo quando o modo não é "medida". Sem isso,
        // o PATCH devolvia 400 e NADA era salvo.
        orientacao_medida: z.string().trim().max(500).nullish(),
        nome: z.string().trim().min(1).max(200).optional(),
        codigo: z.string().trim().min(1).max(100).optional(),
        gtin: z.string().trim().max(50).nullish(),
        unidade: z.string().trim().max(20).nullish(),
        observacao: z.string().trim().max(500).nullish(),
      })
      .parse(req.body);
    const atualizado = await r.db
      .updateTable('produtos')
      .set({ ...body, atualizado_em: new Date() })
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .returningAll()
      .executeTakeFirst();
    if (!atualizado) throw new ApiError(404, 'not_found', 'Produto não encontrado.');
    await r.db.insertInto('auditoria').values({
      empresa_id: c.empresaId,
      usuario_id: c.userId,
      acao: 'produto.atualizado',
      entidade_tipo: 'produto',
      entidade_id: id,
      metadados: Object.keys(body),
    }).execute();
    return atualizado;
  });

  app.get('/api/produtos/:id/estrutura', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const comps = await r.db.selectFrom('produto_composicoes').selectAll().where('produto_pai_id', '=', id).execute();
    const produtos = await r.db.selectFrom('produtos').select(['id', 'codigo', 'nome', 'formato', 'situacao']).where('empresa_id', '=', c.empresaId).execute();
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
