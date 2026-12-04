import { describe, expect, it } from 'vitest';
import { corpoVinculoLocalizacao, lerSaldoDaLocalizacao } from './localizacoes';

describe('edição das localizações de um produto', () => {
  it('vincula e troca localizações sem registrar uma contagem física', () => {
    expect(corpoVinculoLocalizacao('local-2')).toEqual({ bin_id: 'local-2' });
    expect(corpoVinculoLocalizacao('local-2', 'posicao-1')).toEqual({ bin_id: 'local-2', posicaoId: 'posicao-1' });
  });

  it('diferencia saldo vazio de zero verificado e aceita até três casas decimais', () => {
    expect(lerSaldoDaLocalizacao('')).toBeNull();
    expect(lerSaldoDaLocalizacao(' 0 ')).toBe(0);
    expect(lerSaldoDaLocalizacao('0,125')).toBe(0.125);
    expect(lerSaldoDaLocalizacao('0.1234')).toBeNull();
    expect(lerSaldoDaLocalizacao('1e3')).toBeNull();
    expect(lerSaldoDaLocalizacao('-1')).toBeNull();
  });
});
