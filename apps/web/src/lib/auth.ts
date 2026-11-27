import { api } from './api.js';

export type Me = {
  id: string;
  nome: string;
  email: string;
  papel: string;
  empresa_id: string;
};

export const meQuery = {
  queryKey: ['me'] as const,
  queryFn: () => api<Me>('/auth/me'),
};
