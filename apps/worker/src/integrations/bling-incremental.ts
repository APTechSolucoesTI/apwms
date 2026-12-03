import { z } from 'zod';

const intervaloMaximoMs = 24 * 60 * 60 * 1000;
const atrasoEventosMs = 2 * 60 * 1000;
const sobreposicaoMs = 60 * 1000;
export const produtosPorReconciliacao = 25;

const checkpointSchema = z.object({
  inicio: z.iso.datetime(),
  fim: z.iso.datetime(),
  proximaPagina: z.number().int().positive().nullable(),
});

export function janelaIncremental(agora: Date, marcoDaCarga: Date, checkpoint?: unknown) {
  const { data: anterior } = checkpointSchema.safeParse(checkpoint);
  if (anterior?.proximaPagina) {
    return { inicio: anterior.inicio, fim: anterior.fim, pagina: anterior.proximaPagina };
  }
  const marco = anterior ? Date.parse(anterior.fim) : marcoDaCarga.getTime();
  const fim = Math.min(agora.getTime() - atrasoEventosMs, marco + intervaloMaximoMs);
  if (fim <= marco) return;
  return {
    inicio: new Date(marco - sobreposicaoMs).toISOString(),
    fim: new Date(fim).toISOString(),
    pagina: 1,
  };
}
