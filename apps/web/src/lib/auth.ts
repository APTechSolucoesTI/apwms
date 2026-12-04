import { api, fixarEmpresaDaPagina } from './api.js';

export type Me = {
  id: string;
  nome: string;
  email: string;
  papel: string;
  empresa_id: string;
};

export const meQuery = {
  queryKey: ['me'] as const,
  queryFn: async () => {
    const me = await api<Me>('/auth/me');
    fixarEmpresaDaPagina(me.empresa_id);
    return me;
  },
};

export type EmpresaAcessivel = {
  id: string;
  nome: string;
  slug: string;
  logo_url: string | null;
  papel: string;
};

export const empresasAcessiveisQuery = {
  queryKey: ['empresas-acessiveis'] as const,
  queryFn: () => api<EmpresaAcessivel[]>('/auth/empresas'),
};

export const SESSAO_CANAL = 'wms-sessao';
