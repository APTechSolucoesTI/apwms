import { describe, expect, it } from 'vitest';
import { lerQuantidadeOperacao, proximaLeituraOperacao, type OperacaoEstoque } from './operacao-estoque';

describe('operação física no coletor', () => {
  const produto = { id: 'produto', nome: 'Motor', codigo: 'SKU', modoSeparacao: 'unidade' } as const;
  const origem = { id: 'origem', nome: 'Doca', codigo: 'A01' };
  const destino = { id: 'destino', nome: 'Prateleira', codigo: 'B01' };
  const operacao: OperacaoEstoque = {
    id: 'teste', tipo: 'armazenagem', status: 'aberta', produto, origem, destino, leituras: [], quantidade: null,
    documento: null, criadoEm: '2026-12-08T08:00:00.000Z', concluidoEm: null,
    etapas: [
      { tipo: 'origem', referencia: origem.codigo, titulo: 'Leia a origem' },
      { tipo: 'produto', referencia: produto.codigo, titulo: 'Leia o produto' },
      { tipo: 'destino', referencia: destino.codigo, titulo: 'Leia o destino' },
    ],
  };
  const leitura = (etapa: number, codigo: string) => ({ etapa, codigo, em: operacao.criadoEm });

  it('só libera a quantidade após o servidor confirmar todas as etapas obrigatórias', () => {
    expect(proximaLeituraOperacao(operacao)?.numero).toBe(0);
    expect(proximaLeituraOperacao({ ...operacao, leituras: [leitura(0, 'A01'), leitura(0, 'A01')] })?.numero).toBe(1);
    expect(proximaLeituraOperacao({ ...operacao, leituras: [leitura(0, 'A01'), leitura(2, 'B01')] })?.numero).toBe(1);
    expect(proximaLeituraOperacao({ ...operacao, leituras: [leitura(0, 'A01'), leitura(1, 'SKU'), leitura(2, 'B01')] })).toBeNull();
  });

  it('valida quantidade por tipo de operação e unidade', () => {
    expect(lerQuantidadeOperacao('0', 'inventario', 'unidade')).toBe(0);
    expect(lerQuantidadeOperacao('0', 'recebimento', 'unidade')).toBeNull();
    expect(lerQuantidadeOperacao('1,125', 'armazenagem', 'medida')).toBe(1.125);
    expect(lerQuantidadeOperacao('1,125', 'armazenagem', 'kit')).toBeNull();
    expect(lerQuantidadeOperacao('1.1255', 'armazenagem', 'medida')).toBeNull();
    expect(lerQuantidadeOperacao('100000000000', 'movimentacao', 'medida')).toBeNull();
    expect(lerQuantidadeOperacao('1e3', 'inventario', 'unidade')).toBeNull();
  });
});
