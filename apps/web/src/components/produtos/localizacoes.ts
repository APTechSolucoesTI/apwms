export function corpoVinculoLocalizacao(localizacaoId: string, posicaoId?: string) {
  return { bin_id: localizacaoId, ...(posicaoId ? { posicaoId } : {}) };
}

export function lerSaldoDaLocalizacao(texto: string) {
  const valor = texto.trim();
  if (!/^\d+(?:[,.]\d{1,3})?$/.test(valor)) return null;
  const quantidade = Number(valor.replace(',', '.'));
  return Number.isFinite(quantidade) ? quantidade : null;
}
