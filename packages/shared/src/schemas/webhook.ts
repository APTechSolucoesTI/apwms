import { z } from 'zod';

export const webhookEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  date: z.coerce.date(),
  version: z.string(),
  event: z.string(),
  companyId: z.string(),
  data: z.record(z.string(), z.unknown()),
});

export type WebhookEnvelope = z.infer<typeof webhookEnvelopeSchema>;

export const blingStockPayloadSchema = z.object({
  produto: z.object({ id: z.number() }),
  deposito: z.object({
    id: z.number(),
    saldoFisico: z.coerce.number().optional(),
    saldoVirtual: z.coerce.number().optional(),
  }),
  operacao: z.string().optional(),
  quantidade: z.coerce.number().optional(),
  saldoFisicoTotal: z.coerce.number().optional(),
  saldoVirtualTotal: z.coerce.number().optional(),
});

export type BlingStockPayload = z.infer<typeof blingStockPayloadSchema>;

export const blingProductPayloadSchema = z.object({
  id: z.number(),
  nome: z.string().optional(),
  codigo: z.string().optional(),
  tipo: z.string().optional(),
  situacao: z.string().optional(),
  formato: z.string().optional(),
  preco: z.coerce.number().optional(),
  unidade: z.string().optional(),
  idProdutoPai: z.number().optional(),
  categoria: z.object({ id: z.number() }).optional(),
  descricaoCurta: z.string().optional(),
  descricaoComplementar: z.string().optional(),
});

export type BlingProductPayload = z.infer<typeof blingProductPayloadSchema>;
