import { z } from 'zod';

export const produtoSchema = z.object({
  id: z.string().uuid().optional(),
  id_bling: z.number().int().optional(),
  codigo: z.string().trim().min(1, 'Informe o código/SKU'),
  nome: z.string().trim().min(1, 'Informe o nome'),
  tipo: z.enum(['P', 'S', 'N']).default('P'),
  situacao: z.enum(['A', 'I']).default('A'),
  formato: z.enum(['S', 'V', 'E']).default('S'),
  unidade: z.string().trim().optional(),
  gtin: z.string().trim().optional(),
  preco: z.coerce.number().nonnegative().optional(),
  ncm: z.string().trim().optional(),
  imagem_url: z.string().url().optional().or(z.literal('')),
  localizacao_wms: z.string().trim().optional(),
  saldo_fisico: z.coerce.number().default(0),
  saldo_virtual: z.coerce.number().default(0),
});

export type ProdutoInput = z.infer<typeof produtoSchema>;

export const produtoComposicaoSchema = z.object({
  produto_pai_id: z.string().uuid(),
  componente_id: z.string().uuid(),
  quantidade: z.coerce.number().positive(),
  tipo_estoque: z.enum(['F', 'V']).default('F'),
  lancamento_estoque: z.enum(['A', 'M', 'P']).default('A'),
});

export type ProdutoComposicaoInput = z.infer<typeof produtoComposicaoSchema>;

export const mlbSkuMapSchema = z.object({
  mlb_id: z.string().trim().min(1, 'Informe o ID do anúncio (MLB)'),
  sku: z.string().trim().min(1, 'Informe o SKU'),
  produto_id: z.string().uuid().optional(),
  tipo_integracao: z.string().default('MercadoLivre'),
});

export type MlbSkuMapInput = z.infer<typeof mlbSkuMapSchema>;
