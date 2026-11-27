import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/common/status-badge';

export const Route = createFileRoute('/_app/produtos')({
  component: ProdutosPage,
});

function ProdutosPage() {
  const { data: produtos, isPending } = useQuery({
    queryKey: ['produtos'],
    queryFn: async () => api<{ items: any[]; total: number }>('/api/produtos?pageSize=50'),
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Produtos</h1>
          <p className="text-sm text-muted-foreground">Catálogo espelhado do Bling.</p>
        </div>
        <Link to="/full">
          <Button>Ir para Full</Button>
        </Link>
      </div>

      <div className="flex flex-col gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex gap-2">
              <Input placeholder="Buscar por SKU ou nome…" className="flex-1" />
              <Button variant="outline" size="sm">Buscar</Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Catálogo</CardTitle>
          </CardHeader>
          <CardContent>
            {isPending ? (
              <div className="h-64 flex items-center justify-center"><span className="animate-pulse rounded-full bg-muted w-8 h-8"></span></div>
            ) : produtos?.items.length ? (
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b border-border">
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
                      <td className="py-3 text-center"><Badge variant="outline">{p.tipo}</Badge></td>
                      <td className="py-3 text-center">{p.formato === 'E' ? 'Kit' : p.formato === 'V' ? 'Variação' : 'Simples'}</td>
                      <td className="py-3 text-right">{Number(p.saldo_fisico ?? 0).toLocaleString('pt-BR')}</td>
                      <td className="py-3 text-right">{Number(p.saldo_virtual ?? 0).toLocaleString('pt-BR')}</td>
                      <td className="py-3 font-mono text-xs">{p.localizacao_wms || '—'}</td>
                      <td className="py-3 text-right">
                        <Link
                          to={String(p.id)}
                          className="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                          aria-label={`Ver ${p.nome}`}
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3l6 6V4H9"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4"/><path d="M7 11v4a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-4"/></svg>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="h-64 flex flex-col items-center justify-center text-muted-foreground">
                Nenhum produto encontrado.
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
