import { z } from 'zod';

export const webhookEnvelopeSchema = z.object({
  // O exemplo oficial usa a forma de UUID com uma variante fora do RFC 9562.
  eventId: z.guid(),
  date: z.coerce.date(),
  version: z.string(),
  event: z.string(),
  /**
   * ID da empresa no Bling. A documentação mostra o exemplo como número
   * (`"companyId": 123456`), mas o Bling também envia string — por isso
   * aceitamos os dois e normalizamos para texto.
   */
  companyId: z.union([z.string(), z.number()]).transform((valor) => String(valor)),
  data: z.record(z.string(), z.unknown()),
});

export type WebhookEnvelope = z.infer<typeof webhookEnvelopeSchema>;

export const blingCatalogWebhookEventSchema = z.enum([
  'product.created', 'product.updated', 'product.deleted',
  'stock.created', 'stock.updated', 'stock.deleted', 'virtual_stock.updated',
  'product_supplier.created', 'product_supplier.updated', 'product_supplier.deleted',
]);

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
