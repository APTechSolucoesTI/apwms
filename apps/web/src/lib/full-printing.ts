export type FullPrinter = {
  id: string;
  nome: string;
  modo: 'rede' | 'windows';
  destino: string;
  ativa: boolean;
  padrao: boolean;
  agente_visto_em: string | null;
};

export type PrintStatus = 'pendente' | 'despachando' | 'enviado' | 'falhou' | 'indeterminado';

export type FullPrint = {
  id: string;
  status: PrintStatus;
  quantidade: number;
  criado_em: string;
  erro: string | null;
  impressora?: string;
  solicitante?: string | null;
  reimpressao_de?: string | null;
};

export const printStatuses = {
  pendente: { label: 'Na fila', variant: 'neutral' },
  despachando: { label: 'Enviando', variant: 'info' },
  enviado: { label: 'Enviado à impressora', variant: 'success' },
  falhou: { label: 'Falha ao iniciar', variant: 'danger' },
  indeterminado: { label: 'Envio sem confirmação', variant: 'warning' },
} as const;

export function printIsPending(status: PrintStatus) {
  return status === 'pendente' || status === 'despachando';
}
