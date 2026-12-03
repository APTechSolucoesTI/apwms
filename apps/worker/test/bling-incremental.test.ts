import { describe, expect, it, vi } from 'vitest';
import { syncProdutos } from '../src/handlers/sync-bling-produtos.js';
import { janelaIncremental, produtosPorReconciliacao } from '../src/integrations/bling-incremental.js';
import type { BlingRequestOptions } from '../src/integrations/bling-client.js';
import type { WorkerContext } from '../src/context.js';

describe('janela da reconciliação Bling', () => {
  const inicio = new Date('2026-12-01T12:00:00Z');
  const agora = new Date('2026-12-03T12:00:00Z');

  it('recupera um intervalo antigo em janelas pequenas, sem reler o catálogo todo', () => {
    expect(janelaIncremental(agora, inicio)).toEqual({
      inicio: '2026-12-01T11:59:00.000Z',
      fim: '2026-12-02T12:00:00.000Z',
      pagina: 1,
    });
  });

  it('retoma a próxima página na mesma janela, mesmo após reinício', () => {
    const anterior = {
      inicio: '2026-12-01T11:59:00.000Z',
      fim: '2026-12-02T12:00:00.000Z',
      proximaPagina: 3,
    };
    expect(janelaIncremental(agora, inicio, anterior)).toEqual({
      inicio: anterior.inicio,
      fim: anterior.fim,
      pagina: 3,
    });
  });

  it('avança com sobreposição após a última página e deixa os eventos recentes chegarem', () => {
    const anterior = {
      inicio: '2026-12-01T11:59:00.000Z',
      fim: '2026-12-02T12:00:00.000Z',
      proximaPagina: null,
    };
    expect(janelaIncremental(agora, inicio, anterior)).toEqual({
      inicio: '2026-12-02T11:59:00.000Z',
      fim: '2026-12-03T11:58:00.000Z',
      pagina: 1,
    });
    expect(janelaIncremental(agora, agora)).toBeUndefined();
  });

  it('rejeita uma resposta que viola o limite, antes de buscar qualquer detalhe', async () => {
    const data = vi.fn((_rota: string, _opcoes?: BlingRequestOptions) =>
      Array.from({ length: produtosPorReconciliacao + 1 }, (_, id) => ({ id: id + 1 })),
    );
    const proxima = vi.fn();
    const ctx = {} as Pick<WorkerContext, 'db'>;

    await expect(syncProdutos(
      ctx,
      { async data<T>(rota: string, opcoes?: BlingRequestOptions) { return data(rota, opcoes) as T; } },
      'empresa', { produtos: 0, kits: 0, componentes: 0 }, vi.fn(), 'conexao',
      {
        dataAlteracaoInicial: '2026-12-01 11:59:00',
        dataAlteracaoFinal: '2026-12-02 12:00:00',
        paginaIncremental: { numero: 3, limite: produtosPorReconciliacao, verificadoDepoisDe: agora, proxima },
      },
    )).rejects.toMatchObject({ statusCode: 502, reason: 'A lista de produtos excedeu o limite da reconciliação' });
    expect(data).toHaveBeenCalledExactlyOnceWith('/produtos', { query: {
      pagina: 3, limite: 25, criterio: 5,
      dataAlteracaoInicial: '2026-12-01 11:59:00',
      dataAlteracaoFinal: '2026-12-02 12:00:00',
    } });
    expect(proxima).not.toHaveBeenCalled();
  });
});
