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

  app.get('/api/produtos', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { page, pageSize, search, integracaoId } = z
      .object({
        page: z.coerce.number().default(1),
        pageSize: z.coerce.number().default(20),
        search: z.string().optional(),
        /** Filtra o catálogo de uma conexão Bling específica. */
        integracaoId: z.string().uuid().optional(),
      })
      .parse(req.query);
    const base = r.db.selectFrom('produtos').where('empresa_id', '=', c.empresaId);
    const porConexao = integracaoId ? base.where('integracao_id', '=', integracaoId) : base;
    const filtrado = search
      ? porConexao.where((eb) =>
          eb.or([eb('codigo', 'ilike', `%${search}%`), eb('nome', 'ilike', `%${search}%`)]),
        )
      : porConexao;
    const [items, total] = await Promise.all([
      filtrado.selectAll().orderBy('criado_em', 'desc').limit(pageSize).offset((page - 1) * pageSize).execute(),
      filtrado.select((eb) => eb.fn.countAll<number>().as('total')).executeTakeFirst(),
    ]);
    return { items, total: Number(total?.total ?? 0), page, pageSize };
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
        localizacao_wms: z.string().trim().max(120).optional(),
        modo_separacao: z.enum(['unidade', 'kit', 'medida']).optional(),
        orientacao_medida: z.string().trim().max(500).optional(),
        nome: z.string().trim().min(1).max(200).optional(),
        codigo: z.string().trim().min(1).max(100).optional(),
        gtin: z.string().trim().max(50).optional(),
        unidade: z.string().trim().max(20).optional(),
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
