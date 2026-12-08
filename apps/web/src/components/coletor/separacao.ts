type Quantidade = number | string;

export type LocalizacaoColeta = { etiqueta: string; codigo?: string | null; disponivel: number | null; ordem_coleta: number | null };

export type ComponenteKit = {
  id: string;
  sku: string | null;
  nome: string | null;
  quantidade: number;
  gtin?: string | null;
  localizacoes?: LocalizacaoColeta[];
};

export type ItemSeparacao = {
  id: string;
  produto_id?: string | null;
  sku: string | null;
  mlb_id: string | null;
  inventory_id: string | null;
  titulo: string | null;
  ean: string | null;
  codigo_etiqueta_ml?: string | null;
  codigo_catalogo?: string | null;
  qtd_conferida_zpl?: Quantidade | null;
  qtd_confirmada: Quantidade;
  qtd_coletada: Quantidade;
  bin: string | null;
  localizacoes?: LocalizacaoColeta[];
  status_item: string;
  atualizado_em: string;
  imagem_url?: string | null;
  modo_separacao?: 'unidade' | 'kit' | 'medida' | null;
  orientacao_medida?: string | null;
  componentes?: ComponenteKit[];
};

export type ProgressoItem = Pick<ItemSeparacao, 'id' | 'status_item' | 'qtd_confirmada' | 'qtd_coletada'>;
export type AtualizacaoItem = Pick<ItemSeparacao, 'id' | 'status_item' | 'qtd_coletada' | 'qtd_conferida_zpl' | 'atualizado_em'>;
export type LeituraComponente = { codigo: string; localizacao?: string };
export type RegistroSeparacao = { ok: boolean; qtdColetada?: number; observacao?: string; codigo?: string; localizacao?: string; leiturasComponentes?: LeituraComponente[] };

export const formatarQuantidade = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 }).format;

export function exibicaoItem(item: ItemSeparacao) {
  return item.titulo || item.sku || item.mlb_id || 'Produto sem descrição';
}

export function remessaAberta(status: string) {
  return status === 'rascunho' || status === 'separando';
}

export function codigoCorresponde(leitura: string, codigos: (string | null | undefined)[]) {
  const codigo = leitura.trim().toUpperCase();
  return codigo !== '' && codigos.some((esperado) => esperado?.trim().toUpperCase() === codigo);
}

export function lerMetragem(texto: string) {
  const valor = texto.trim();
  if (!/^\d+(?:[,.]\d+)?$/.test(valor)) return null;
  const numero = Number(valor.replace(',', '.'));
  return Number.isFinite(numero) ? numero : null;
}

export function estaConferido(item: ProgressoItem) {
  return item.status_item === 'conferido' && Number(item.qtd_coletada) === Number(item.qtd_confirmada);
}

export function proximoItemPendente<T extends ProgressoItem>(lista: T[], aposId?: string) {
  const indice = lista.findIndex((item) => item.id === aposId);
  const ordenados = [...lista.slice(indice + 1), ...lista.slice(0, Math.max(0, indice))];
  return ordenados.find((item) => !estaConferido(item));
}
