import { describe, expect, it } from 'vitest';
import { codigoCorresponde, estaConferido, lerMetragem, proximoItemPendente } from './separacao';

describe('entrada do coletor', () => {
  it('aceita o código como lido pelo scanner e preserva zeros à esquerda', () => {
    expect(codigoCorresponde('\t000123\r\n', ['000123'])).toBe(true);
    expect(codigoCorresponde('123', ['000123'])).toBe(false);
    expect(codigoCorresponde('sku-001', ['SKU-001'])).toBe(true);
    expect(codigoCorresponde(' ', [null, ''])).toBe(false);
  });

  it('aceita casas decimais em pt-BR e rejeita entradas ambíguas', () => {
    expect(lerMetragem(' 1,25 ')).toBe(1.25);
    expect(lerMetragem('1.25')).toBe(1.25);
    for (const invalido of ['', '1,5,2', '-1', '1e2', '2 m', '1.250,50']) {
      expect(lerMetragem(invalido)).toBeNull();
    }
  });
});

describe('progresso do coletor', () => {
  const parcial = { id: 'A', qtd_coletada: '1', qtd_confirmada: '2', status_item: 'coletado' };
  const concluido = { id: 'B', qtd_coletada: '2', qtd_confirmada: '2', status_item: 'conferido' };
  const divergente = { id: 'C', qtd_coletada: '2', qtd_confirmada: '2', status_item: 'erro' };

  it('exige quantidade e status corretos antes de considerar um item conferido', () => {
    expect(estaConferido(concluido)).toBe(true);
    expect(estaConferido({ ...concluido, qtd_coletada: '1' })).toBe(false);
    expect(estaConferido(divergente)).toBe(false);
  });

  it('retoma um item pendente e pula os já conferidos no próximo avanço', () => {
    const itens = [parcial, concluido, divergente];
    expect(proximoItemPendente(itens)?.id).toBe('A');
    expect(proximoItemPendente(itens, 'A')?.id).toBe('C');
    expect(proximoItemPendente(itens, 'C')?.id).toBe('A');
    expect(proximoItemPendente([parcial], 'A')).toBeUndefined();
    expect(proximoItemPendente([concluido])).toBeUndefined();
  });
});
