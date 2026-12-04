import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { requireEmpresa, requireAdmin, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';
import { blingCatalogWebhookEventSchema, webhookEnvelopeSchema } from '@wms/shared';
import { decryptSecret, sql } from '@wms/db';

const envelopeSchema = z.object({
  provedor: z.enum(['bling', 'ml']),
});

const mlNotificationSchema = z.object({
  _id: z.string().min(1).max(120).optional(),
  user_id: z.union([z.string(), z.number().int()]).transform(String),
  application_id: z.union([z.string(), z.number().int()]).transform(String),
  topic: z.string(),
  resource: z.string().max(255),
  sent: z.coerce.date().optional(),
});

const webhookColumns = [
  'id', 'empresa_id', 'provedor', 'url', 'ativo', 'eventos',
  'integracao_id', 'integracao_ml_id', 'atualizado_em',
] as const;

export function assinaturaBlingValida(header: string | string[] | undefined, raw: Buffer | undefined, segredo: string): boolean {
  if (typeof header !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(header) || !raw || !segredo) return false;
  const esperada = createHmac('sha256', segredo).update(raw).digest();
  return timingSafeEqual(esperada, Buffer.from(header.slice(7), 'hex'));
}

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

  app.post('/api/webhooks/:provedor', async (req, reply) => {
    const { provedor } = envelopeSchema.parse(req.params);
    if (provedor === 'ml') {
      const notification = mlNotificationSchema.parse(req.body);
      if (notification.topic !== 'fbm_stock_operations'
          || !/^\/stock\/fulfillment\/operations\/[\w-]+$/.test(notification.resource)) {
        return reply.code(200).send({ ok: true, ignorado: true });
      }
      const conexoes = await r.db.selectFrom('integracao_ml as i')
        .innerJoin('config_webhook as c', (join) => join
          .onRef('c.integracao_ml_id', '=', 'i.id')
          .onRef('c.empresa_id', '=', 'i.empresa_id'))
        .select('i.empresa_id')
        .where('i.user_id', '=', notification.user_id)
        .where('i.client_id', '=', notification.application_id)
        .where('c.provedor', '=', 'ml')
        .where('c.ativo', '=', true)
        .where('i.encrypted_access_token', 'is not', null)
        .distinct().limit(2).execute();
      if (conexoes.length !== 1) {
        throw new ApiError(404, 'webhook_nao_configurado', 'Conta Mercado Livre não configurada para notificações.');
      }
      await r.db.insertInto('webhook_events').values({
        empresa_id: conexoes[0]!.empresa_id,
        provedor,
        event_id: notification._id ?? createHash('sha256').update(JSON.stringify([
          notification.application_id, notification.user_id, notification.topic, notification.resource,
        ])).digest('hex'),
        event: notification.topic,
        date: notification.sent ?? null,
        payload: { resource: notification.resource },
        erro: 'Notificação recebida. Operação ainda não reconciliada com a API do Mercado Livre.',
      }).onConflict((oc) => oc.columns(['empresa_id', 'provedor', 'event_id']).doNothing()).execute();
      return reply.code(200).send({ ok: true, received: true });
    }

    const envelope = webhookEnvelopeSchema.parse(req.body);
    const candidatos = await r.db.selectFrom('integracao_bling as i')
      .innerJoin('config_webhook as c', (join) => join
        .onRef('c.integracao_id', '=', 'i.id')
        .onRef('c.empresa_id', '=', 'i.empresa_id'))
      .select(['i.id', 'i.empresa_id', 'i.encrypted_client_secret', 'c.eventos'])
      .where('i.empresa_bling_id', '=', envelope.companyId)
      .where('c.provedor', '=', 'bling')
      .where('c.ativo', '=', true)
      .execute();
    const raw = (req as typeof req & { rawBody?: Buffer }).rawBody;
    const autorizados = candidatos.filter((candidato) => {
      if (!candidato.encrypted_client_secret) return false;
      try {
        return assinaturaBlingValida(
          req.headers['x-bling-signature-256'], raw,
          decryptSecret(candidato.encrypted_client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
        );
      } catch {
        return false;
      }
    });
    if (autorizados.length !== 1) {
      throw new ApiError(401, 'invalid_signature', 'Assinatura ou conta do webhook Bling inválida.');
    }
    const integracao = autorizados[0]!;
    if (!blingCatalogWebhookEventSchema.safeParse(envelope.event).success) {
      return reply.code(202).send({ ok: true, ignorado: true });
    }
    const estoqueVirtualHabilitado = envelope.event === 'virtual_stock.updated'
      && integracao.eventos.some((evento) => /^stock\.(created|updated|deleted)$/.test(evento));
    if (integracao.eventos.length && !integracao.eventos.includes(envelope.event) && !estoqueVirtualHabilitado) {
      return reply.code(202).send({ ok: true, ignorado: true });
    }

    const inserted = await r.db.insertInto('webhook_events').values({
      empresa_id: integracao.empresa_id,
      integracao_id: integracao.id,
      provedor,
      event_id: envelope.eventId,
      event: envelope.event,
      date: envelope.date,
      payload: envelope.data,
    }).onConflict((oc) => oc.columns(['empresa_id', 'provedor', 'event_id']).doNothing())
      .returning('id').executeTakeFirst();

    const receipt = inserted ?? await r.db.updateTable('webhook_events')
      .set({
        integracao_id: integracao.id,
        tentativas: sql<number>`case when integracao_id is null then 0 else tentativas end`,
      })
      .where('provedor', '=', 'bling').where('event_id', '=', envelope.eventId)
      .where('empresa_id', '=', integracao.empresa_id)
      .where((eb) => eb.or([eb('integracao_id', 'is', null), eb('integracao_id', '=', integracao.id)]))
      .where('processado_em', 'is', null).where('falhou_em', 'is', null)
      .returning('id').executeTakeFirst();

    if (!receipt) return reply.code(202).send({ ok: true, duplicado: true });

    // O Postgres confirma o recebimento. A publicação acelera o processamento;
    // a recuperação do worker também encontra recibos que ficaram sem job.
    void r.queues['wms-webhook-bling'].add('evento', { receiptId: receipt.id }, {
      attempts: 4,
      backoff: { type: 'exponential', delay: 3000, jitter: 0.5 },
      jobId: receipt.id,
    }).catch((error: unknown) => {
      req.log.warn({ err: error, receiptId: receipt.id }, 'Evento Bling salvo para encaminhamento posterior');
    });

    return reply.code(202).send({ ok: true, received: true, duplicado: !inserted });
  });

  /** Lista os webhooks configurados, com o nome da conexão dona de cada um. */
  app.get('/api/webhooks', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db
      .selectFrom('config_webhook')
      .select(webhookColumns)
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
      if (!b.integracaoMlId) throw new ApiError(400, 'integracao_obrigatoria', 'Escolha a conta Mercado Livre.');
      const conexao = await r.db.selectFrom('integracao_ml').select('id')
        .where('id', '=', b.integracaoMlId).where('empresa_id', '=', c.empresaId)
        .executeTakeFirst();
      if (!conexao) throw new ApiError(404, 'not_found', 'Conta Mercado Livre não encontrada.');
      integracaoMlId = conexao.id;
    }

    const existente = await r.db.selectFrom('config_webhook').select('id')
      .where('provedor', '=', b.provedor)
      .where('empresa_id', '=', c.empresaId)
      .where(integracaoId ? 'integracao_id' : 'integracao_ml_id', '=', integracaoId ?? integracaoMlId)
      .executeTakeFirst();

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
        .returning(webhookColumns)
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
      .returning(webhookColumns)
      .executeTakeFirst();
    return row;
  });

  app.put('/api/webhooks/:id', async (req) => {
    const c = requireAdmin(req.ctx);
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
      .returning(webhookColumns)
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
