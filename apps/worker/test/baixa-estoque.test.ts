import { expect, it, vi } from 'vitest';
import type { WorkerContext } from '../src/context.js';
import { handleBaixaEstoque } from '../src/handlers/baixa-estoque.js';

it('encerra um job legado de baixa sem usar a integração nem alterar a remessa', async () => {
  const warn = vi.fn();
  const ctx = new Proxy({ log: { warn } } as unknown as WorkerContext, {
    get(target, property) {
      if (property !== 'log') throw new Error('O job desativado acessou um recurso operacional.');
      return target.log;
    },
  });

  await handleBaixaEstoque(ctx, { data: { remessaId: 'remessa-legada', empresaId: 'empresa-teste' } });

  expect(warn).toHaveBeenCalledOnce();
});
