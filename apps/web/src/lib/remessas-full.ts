import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

type RemessaFull = {
  id: string;
  id_remessa_ml: string;
  status_wms: string;
  qtd_itens: number | null;
  qtd_itens_confirmados: number | null;
  criado_em: string;
};

type PaginaRemessas = { items: RemessaFull[]; total: number; page: number; pageSize: number };

export function buscarPaginaRemessasFull(page: number, pageSize: number, search: string, signal: AbortSignal) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (search) params.set('search', search);
  return api<PaginaRemessas>(`/api/remessas-full?${params}`, { signal });
}

export function remessasFullQuery(page: number, pageSize: number, search = '') {

  return queryOptions({
    queryKey: ['remessas-full', { page, pageSize, search }],
    queryFn: ({ signal }) => buscarPaginaRemessasFull(page, pageSize, search, signal),
  });
}
