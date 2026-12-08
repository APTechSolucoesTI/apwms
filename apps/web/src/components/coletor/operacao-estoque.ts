import type { ModoSeparacao } from '@wms/shared';
import { lerSaldoDaLocalizacao } from '../produtos/localizacoes';

export const rotaOperacoesEstoque = '/api/estoque/operacoes-coletor';

export const tiposOperacaoEstoque = {
  recebimento: { rotulo: 'Recebimento', descricao: 'Registre a entrada de mercadoria.', usaOrigem: false },
  armazenagem: { rotulo: 'Armazenagem', descricao: 'Mova da área de recebimento para a posição de estoque.', usaOrigem: true },
  movimentacao: { rotulo: 'Movimentação', descricao: 'Transfira entre duas posições.', usaOrigem: true },
  inventario: { rotulo: 'Inventário', descricao: 'Registre a contagem de uma posição.', usaOrigem: false },
} as const;

export type TipoOperacaoEstoque = keyof typeof tiposOperacaoEstoque;
export type IdentificacaoEstoque = { id: string; nome: string; codigo: string };
export type NovaOperacaoEstoque = {
  id: string;
  tipo: TipoOperacaoEstoque;
  produtoId: string;
  origemId?: string;
  destinoId: string;
  documento?: string;
};

type EtapaOperacaoEstoque = { tipo: 'origem' | 'destino' | 'produto'; titulo: string; referencia: string };
type LeituraOperacaoEstoque = { etapa: number; codigo: string; em: string };

export type OperacaoEstoque = {
  id: string;
  tipo: TipoOperacaoEstoque;
  status: 'aberta' | 'concluida' | 'cancelada';
  produto: IdentificacaoEstoque & { modoSeparacao: ModoSeparacao };
  origem: IdentificacaoEstoque | null;
  destino: IdentificacaoEstoque | null;
  etapas: EtapaOperacaoEstoque[];
  leituras: LeituraOperacaoEstoque[];
  quantidade: number | null;
  documento: string | null;
  criadoEm: string;
  concluidoEm: string | null;
};

export function proximaLeituraOperacao(operacao: OperacaoEstoque) {
  const lidas = new Set(operacao.leituras.map(({ etapa }) => etapa));
  const numero = operacao.etapas.findIndex((_, indice) => !lidas.has(indice));
  return numero < 0 ? null : { ...operacao.etapas[numero]!, numero };
}

export function lerQuantidadeOperacao(texto: string, tipo: TipoOperacaoEstoque, modo: ModoSeparacao) {
  if (modo !== 'medida' && !/^\d+$/.test(texto.trim())) return null;
  const quantidade = lerSaldoDaLocalizacao(texto);
  const minima = tipo === 'inventario' ? 0 : 0.001;
  return quantidade !== null && quantidade >= minima && quantidade <= 99_999_999_999.999 ? quantidade : null;
}
