import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Search, Package } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/produtos')({
  component: ProdutosPage,
});

function ProdutosPage() {
  const queryClient = useQueryClient();
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  const [conexao, setConexao] = useState('');

  // As conexões Bling: cada unidade da Nadel tem o seu catálogo.
  const { data: integracao } = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () =>
      api<{ conexoes: { id: string; nome: string; conectado: boolean }[] }>(
        '/api/integrations/bling',
      ),
  });

  const { data: produtos, isPending, isFetching } = useQuery({
    queryKey: ['produtos', termo, conexao],
    queryFn: async () =>
      api<{ items: any[]; total: number }>(
        `/api/produtos?pageSize=100${termo ? `&search=${encodeURIComponent(termo)}` : ''}${
          conexao ? `&integracaoId=${conexao}` : ''
        }`,
      ),
  });

  const sincronizar = useMutation({
    mutationFn: async () => api('/api/integrations/bling/sync', { method: 'POST' }),
    onSuccess: () => {
      // A sincronização roda em background; o catálogo reflete o resultado em instantes.
      setTimeout(() => queryClient.invalidateQueries({ queryKey: ['produtos'] }), 8000);
    },
  });

  function buscar(e: React.FormEvent) {
    e.preventDefault();
    setTermo(busca.trim());
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Produtos</h1>
          <p className="text-sm text-muted-foreground">
            Catálogo espelhado do Bling — {produtos?.total ?? 0} produto(s).
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => sincronizar.mutate()}
            disabled={sincronizar.isPending}
          >
            <RefreshCw
              className={`mr-1.5 size-4 ${sincronizar.isPending ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Sincronizar Bling
          </Button>
          <Link to="/full">
            <Button>Ir para Full</Button>
          </Link>
        </div>
      </div>

      <Card>
        <CardContent className="p-4">
          <form onSubmit={buscar} className="flex flex-wrap gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar por SKU ou nome…"
                className="pl-9"
                aria-label="Buscar produto"
              />
            </div>
            {(integracao?.conexoes?.length ?? 0) > 1 && (
              <select
                value={conexao}
                onChange={(e) => setConexao(e.target.value)}
                aria-label="Filtrar por conexão"
                className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Todas as conexões</option>
                {integracao?.conexoes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome}
                  </option>
                ))}
              </select>
            )}
            <Button type="submit" variant="outline" size="sm">
              Buscar
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Catálogo
            {isFetching && !isPending && (
              <RefreshCw className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isPending ? (
            <div className="flex h-64 items-center justify-center">
              <span className="size-8 animate-pulse rounded-full bg-muted"></span>
            </div>
          ) : produtos?.items.length ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="pb-3">SKU</th>
                    <th className="pb-3">Nome</th>
                    <th className="pb-3 text-center">Tipo</th>
                    <th className="pb-3 text-center">Formato</th>
                    <th className="pb-3 text-right">Saldo Físico</th>
                    <th className="pb-3 text-right">Saldo Virtual</th>
                    <th className="pb-3">Localização WMS</th>
                    <th className="pb-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {produtos.items.map((p) => (
                    <tr key={p.id} className="border-b border-border hover:bg-muted/50">
                      <td className="py-3 font-mono text-xs">{p.codigo}</td>
                      <td className="py-3">{p.nome}</td>
                      <td className="py-3 text-center">
                        <Badge variant="outline">{p.tipo}</Badge>
                      </td>
                      <td className="py-3 text-center">
                        {p.formato === 'E' ? 'Kit' : p.formato === 'V' ? 'Variação' : 'Simples'}
                      </td>
                      <td className="py-3 text-right">
                        {Number(p.saldo_fisico ?? 0).toLocaleString('pt-BR')}
                      </td>
                      <td className="py-3 text-right">
                        {Number(p.saldo_virtual ?? 0).toLocaleString('pt-BR')}
                      </td>
                      <td className="py-3 font-mono text-xs">{p.localizacao_wms || '—'}</td>
                      <td className="py-3 text-right">
                        <Link
                          to={String(p.id)}
                          className="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                          aria-label={`Ver ${p.nome}`}
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3l6 6V4H9"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2 2V4"/><path d="M7 11v4a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-4"/></svg>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-muted-foreground">
              <Package className="size-8" aria-hidden="true" />
              {termo ? 'Nenhum produto encontrado para a busca.' : 'Nenhum produto sincronizado ainda.'}
              {!termo && (
                <p className="text-xs">Clique em “Sincronizar Bling” para importar o catálogo.</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
