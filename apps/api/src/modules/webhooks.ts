import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { requireEmpresa, requireAdmin, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';
import { webhookEnvelopeSchema, blingStockPayloadSchema, blingProductPayloadSchema } from '@wms/shared';
import { decryptSecret } from '@wms/db';

const envelopeSchema = z.object({
  provedor: z.enum(['bling', 'ml']),
});

const salvarSchema = z.object({
  provedor: z.enum(['bling', 'ml']),
  url: z.string().url(),
  /** Só para o Mercado Livre: a conta ML dona do webhook. */
  integracaoMlId: z.string().uuid().optional(),
  /** Só para o Bling: a conexão dona do webhook (o segredo é o seu client_secret). */
  integracaoId: z.string().uuid().optional(),
  ativo: z.boolean().default(true),
  eventos: z.array(z.string()).default([]),
});

export function registerWebhooks(app: FastifyInstance, r: Resources) {
  // O HMAC do Bling é calculado sobre o corpo bruto; capturamos antes do parse.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as unknown as { rawBody: Buffer }).rawBody = body as Buffer;
    try {
      done(null, body.length ? JSON.parse((body as Buffer).toString('utf8')) : {});
    } catch {
      done(new Error('Corpo JSON inválido.'), undefined);
    }
  });

  /**
   * Segredo de validação do webhook Bling.
   *
   * O segredo é o client_secret do APLICATIVO que originou o evento. Cada
   * unidade da Nadel tem seu próprio aplicativo Bling, então o segredo do
   * webhook de "Nadel CNC" não vale para "Nadel Pneumática" — por isso
   * buscamos o client_secret da conexão que o companyId identificou.
   */
  async function segredoDaConexao(
    integracaoId: string | undefined,
    fallback: string | null,
  ): Promise<string | null> {
    if (!integracaoId) return fallback;
    const linha = await r.db
      .selectFrom('integracao_bling')
      .select('encrypted_client_secret')
      .where('id', '=', integracaoId)
      .executeTakeFirst();
    if (!linha?.encrypted_client_secret) return fallback;
    try {
      return decryptSecret(linha.encrypted_client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY);
    } catch {
      return fallback;
    }
  }

  app.post('/api/webhooks/:provedor', async (req, reply) => {
    const { provedor } = envelopeSchema.parse(req.params);

    const envelope = webhookEnvelopeSchema.parse(req.body);

    // Roteia pela empresa do Bling (companyId): a Nadel tem três unidades, cada
    // uma com sua própria conta e seu próprio aplicativo (e seu próprio
    // segredo de webhook).
    const integracao =
      provedor === 'bling'
        ? await r.db
            .selectFrom('integracao_bling')
            .select(['id', 'empresa_id', 'nome'])
            .where('empresa_bling_id', '=', envelope.companyId)
            .executeTakeFirst()
        : null;

    const config = await r.db
      .selectFrom('config_webhook')
      .select(['segredo', 'ativo', 'eventos', 'integracao_id'])
      .where('provedor', '=', provedor)
      .where('ativo', '=', true)
      .executeTakeFirst();
    if (!config) throw new ApiError(404, 'not_found', 'Webhook não configurado para este provedor.');

    const signature = req.headers['x-bling-signature-256'];
    const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
    if (provedor === 'bling') {
      const segredo = await segredoDaConexao(
        integracao?.id ?? config.integracao_id ?? undefined,
        config.segredo,
      );
      if (segredo) {
        // A assinatura é obrigatória. Sem esta checagem, qualquer um que
        // descobrisse a URL conseguiria injetar mudanças de produto no
        // catálogo — a assinatura é o que prova que a chamada veio do Bling.
        if (typeof signature !== 'string' || !raw) {
          throw new ApiError(
            401,
            'assinatura_ausente',
            'Assinatura do webhook ausente. O Bling sempre envia X-Bling-Signature-256.',
          );
        }
        const expected = createHmac('sha256', Buffer.from(segredo, 'utf8'))
          .update(raw)
          .digest('hex');
        const provided = signature.replace(/^sha256=/i, '');
        const a = Buffer.from(expected);
        const b = Buffer.from(provided);
        if (a.length !== b.length || !timingSafeEqual(a, b))
          throw new ApiError(401, 'invalid_signature', 'Assinatura do webhook inválida.');
      }
    }

    // Idempotência: não reprocessar event_id já visto
    const existente = await r.db
      .selectFrom('webhook_events')
      .select('id')
      .where('provedor', '=', provedor)
      .where('event_id', '=', envelope.eventId)
      .executeTakeFirst();
    if (existente) return reply.code(202).send({ ok: true, duplicado: true });

    // A empresa do WMS vem da conexão Bling (cada unidade pertence a uma
    // empresa do WMS); sem conexão conhecida, cai na empresa padrão.
    let empresaId = integracao?.empresa_id ?? null;
    if (!empresaId) {
      const empresa = await r.db
        .selectFrom('empresas')
        .select('id')
        .where('slug', '=', 'nadel')
        .executeTakeFirst();
      if (!empresa)
        throw new ApiError(503, 'empresa_nao_configurada', 'Nenhuma empresa configurada para receber webhooks.');
      empresaId = empresa.id;
    }

    await r.db.insertInto('webhook_events').values({
      empresa_id: empresaId,
      provedor,
      event_id: envelope.eventId,
      event: envelope.event,
      date: envelope.date,
      payload: envelope.data,
    }).execute();

    // Processamento assíncrono: o worker aplica a mudança e emite o Socket.IO.
    const fila = provedor === 'bling' ? 'wms-webhook-bling' : 'wms-webhook-ml';
    await r.queues[fila]
      .add(
        'evento',
        {
          eventId: envelope.eventId,
          event: envelope.event,
          companyId: envelope.companyId,
          data: envelope.data,
          empresaId,
          integracaoId: integracao?.id ?? null,
        },
        { attempts: 5, backoff: { type: 'exponential', delay: 3000 }, jobId: envelope.eventId },
      )
      .catch(() => undefined);

    return reply.code(202).send({ ok: true, received: true });
  });

  /** Lista os webhooks configurados, com o nome da conexão dona de cada um. */
  app.get('/api/webhooks', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db
      .selectFrom('config_webhook')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .orderBy('provedor', 'asc')
      .execute();

    const conexoesBling = await r.db
      .selectFrom('integracao_bling')
      .select(['id', 'nome'])
      .where('empresa_id', '=', c.empresaId)
      .execute();
    const conexoesMl = await r.db
      .selectFrom('integracao_ml')
      .select(['id', 'nome'])
      .where('empresa_id', '=', c.empresaId)
      .execute();

    return rows.map((row) => ({
      ...row,
      nome_conexao:
        conexoesBling.find((c2) => c2.id === row.integracao_id)?.nome ??
        conexoesMl.find((c2) => c2.id === row.integracao_ml_id)?.nome ??
        null,
    }));
  });

  /**
   * Cadastra (ou atualiza) a configuração de webhook.
   *
   * Para o Bling, o segredo NÃO é informado: ele é o client_secret da
   * própria conexão, que já está criptografado no banco. Assim não há como
   * o usuário cadastrar um segredo que não bate com a assinatura.
   */
  app.post('/api/webhooks', async (req) => {
    const c = requireAdmin(req.ctx);
    const b = salvarSchema.parse(req.body);

    let segredo = '';
    let integracaoId: string | null = null;
    let integracaoMlId: string | null = null;

    if (b.provedor === 'bling') {
      if (!b.integracaoId)
        throw new ApiError(
          400,
          'integracao_obrigatoria',
          'Escolha a conexão Bling que receberá o webhook.',
        );
      const conexao = await r.db
        .selectFrom('integracao_bling')
        .select(['id', 'encrypted_client_secret'])
        .where('id', '=', b.integracaoId)
        .where('empresa_id', '=', c.empresaId)
        .executeTakeFirst();
      if (!conexao) throw new ApiError(404, 'not_found', 'Conexão Bling não encontrada.');
      integracaoId = conexao.id;
      // Guardamos o segredo guardado; a validação usa o client_secret da conexão.
      segredo = conexao.encrypted_client_secret ?? '';
    } else {
      integracaoMlId = b.integracaoMlId ?? null;
      segredo = '';
    }

    const existente = integracaoId
      ? await r.db
          .selectFrom('config_webhook')
          .select('id')
          .where('provedor', '=', b.provedor)
          .where('integracao_id', '=', integracaoId)
          .executeTakeFirst()
      : null;

    if (existente) {
      const row = await r.db
        .updateTable('config_webhook')
        .set({
          url: b.url,
          segredo,
          ativo: b.ativo,
          eventos: b.eventos,
          integracao_id: integracaoId,
          integracao_ml_id: integracaoMlId,
          atualizado_em: new Date(),
        })
        .where('id', '=', existente.id)
        .returningAll()
        .executeTakeFirst();
      return row;
    }

    const row = await r.db
      .insertInto('config_webhook')
      .values({
        empresa_id: c.empresaId,
        provedor: b.provedor,
        url: b.url,
        segredo,
        ativo: b.ativo,
        eventos: b.eventos,
        integracao_id: integracaoId,
        integracao_ml_id: integracaoMlId,
      })
      .returningAll()
      .executeTakeFirst();
    return row;
  });

  app.put('/api/webhooks/:id', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z
      .object({
        url: z.string().url().optional(),
        ativo: z.boolean().optional(),
        eventos: z.array(z.string()).optional(),
      })
      .parse(req.body);
    const row = await r.db
      .updateTable('config_webhook')
      .set(b)
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', 'Webhook não encontrado.');
    return row;
  });

  app.delete('/api/webhooks/:id', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = await r.db
      .deleteFrom('config_webhook')
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .returning('id')
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', 'Webhook não encontrado.');
    return { success: true };
  });
}
