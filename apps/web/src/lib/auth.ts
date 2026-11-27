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
    const { api } = await import('./api.js');
    return api<Me>('/auth/me');
  },
};
