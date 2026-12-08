import { z } from 'zod';

export const tipoEtiquetaSchema = z.enum(['produto', 'localizacao', 'full']);
export type TipoEtiqueta = z.infer<typeof tipoEtiquetaSchema>;

export const modeloEtiquetaSchema = z.object({
  largura_mm: z.number().int().min(35).max(150),
  altura_mm: z.number().int().min(20).max(150),
  dpi: z.union([z.literal(203), z.literal(300)]),
  simbologia: z.enum(['qr', 'code128']).default('qr'),
});
export type ModeloEtiqueta = z.infer<typeof modeloEtiquetaSchema>;

export const modelosPadraoEtiqueta: Record<TipoEtiqueta, ModeloEtiqueta> = {
  produto: { largura_mm: 60, altura_mm: 35, dpi: 203, simbologia: 'qr' },
  localizacao: { largura_mm: 80, altura_mm: 50, dpi: 203, simbologia: 'qr' },
  full: { largura_mm: 50, altura_mm: 25, dpi: 203, simbologia: 'qr' },
};
