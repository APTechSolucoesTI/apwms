import { z } from 'zod';

export const remessaFullSchema = z.object({
  id_remessa_ml: z.string().trim().min(1),
  status: z.string().default('rascunho'),
  data_criacao: z.coerce.date().optional(),
  data_agendamento_cd: z.coerce.date().optional(),
  destino_cd: z.string().trim().optional(),
});

export type RemessaFullInput = z.infer<typeof remessaFullSchema>;

export const remessaItemSchema = z.object({
  inventory_id: z.string().trim().optional(),
  sku: z.string().trim().optional(),
  mlb_id: z.string().trim().optional(),
  produto_id: z.string().uuid().optional(),
  titulo: z.string().trim().optional(),
  ean: z.string().trim().optional(),
  qtd_solicitada: z.coerce.number().nonnegative().default(0),
  qtd_confirmada: z.coerce.number().nonnegative().default(0),
  bin: z.string().trim().optional(),
});

export type RemessaItemInput = z.infer<typeof remessaItemSchema>;

export const mlItemSchema = z.object({
  id: z.string().trim(),
  titulo: z.string().trim().optional(),
  seller_sku: z.string().trim().optional(),
  inventory_id: z.string().trim().optional(),
  available_quantity: z.coerce.number().nonnegative().optional(),
  variation_id: z.string().trim().optional(),
});

export type MlItemInput = z.infer<typeof mlItemSchema>;
