import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { requireEmpresa, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';
import { webhookEnvelopeSchema, blingStockPayloadSchema, blingProductPayloadSchema } from '@wms/shared';

const envelopeSchema = z.object({
  provedor: z.enum(['bling', 'ml']),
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

    const envelope = webhookEnvelopeSchema.parse(req.body);

    // Roteia pela empresa do Bling (companyId): a Nadel tem três unidades, cada
    // uma com sua própria conta e seu próprio webhook. O segredo da assinatura
    // é o da conexão correspondente.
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
      .select(['segredo', 'ativo', 'eventos'])
      .where('provedor', '=', provedor)
      .where('ativo', '=', true)
      .executeTakeFirst();
    if (!config) throw new ApiError(404, 'not_found', 'Webhook não configurado para este provedor.');

    const signature = req.headers['x-bling-signature-256'];
    const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
    if (provedor === 'bling' && config.segredo) {
      // A assinatura é obrigatória quando há segredo configurado. Sem esta
      // checagem, qualquer um que descubra a URL conseguiria injetar mudanças
      // de produto no catálogo — a assinatura é o que prova que a chamada veio
      // mesmo do Bling.
      if (typeof signature !== 'string' || !raw) {
        throw new ApiError(
          401,
          'assinatura_ausente',
          'Assinatura do webhook ausente. O Bling sempre envia X-Bling-Signature-256.',
        );
      }
      const expected = createHmac('sha256', Buffer.from(config.segredo, 'utf8')).update(raw).digest('hex');
      const provided = signature.replace(/^sha256=/i, '');
      const a = Buffer.from(expected);
      const b = Buffer.from(provided);
      if (a.length !== b.length || !timingSafeEqual(a, b))
        throw new ApiError(401, 'invalid_signature', 'Assinatura do webhook inválida.');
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
    // empresa do WMS); sem conexão conocida, cai na empresa padrão.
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

  app.get('/api/webhooks', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db.selectFrom('config_webhook').selectAll().where('empresa_id', '=', c.empresaId).execute();
    return rows;
  });

  app.post('/api/webhooks', async (req) => {
    const c = requireEmpresa(req.ctx);
    const b = z.object({ provedor: z.string(), url: z.string().url(), segredo: z.string().min(1), ativo: z.boolean().default(true), eventos: z.array(z.string()).default([]) }).parse(req.body);
    const row = await r.db.insertInto('config_webhook').values({
      empresa_id: c.empresaId,
      provedor: b.provedor,
      url: b.url,
      segredo: b.segredo,
      ativo: b.ativo,
      eventos: b.eventos,
    }).returningAll().executeTakeFirst();
    return row;
  });

  app.put('/api/webhooks/:id', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ url: z.string().url().optional(), segredo: z.string().optional(), ativo: z.boolean().optional(), eventos: z.array(z.string()).optional() }).parse(req.body);
    const row = await r.db.updateTable('config_webhook').set(b).where('id', '=', id).where('empresa_id', '=', c.empresaId).returningAll().executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', 'Webhook não encontrado.');
    return row;
  });

  app.delete('/api/webhooks/:id', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = await r.db.deleteFrom('config_webhook').where('id', '=', id).where('empresa_id', '=', c.empresaId).returning('id').executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', 'Webhook não encontrado.');
    return { success: true };
  });
}
