import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/common/status-badge';

export const Route = createFileRoute('/_app/full')({
  component: FullPage,
});

function FullPage() {
  const { data: remessas, isPending } = useQuery({
    queryKey: ['remessas-full'],
    queryFn: async () => api<{ items: any[]; total: number }>('/api/remessas-full?pageSize=50'),
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Remessas Full</h1>
          <p className="text-sm text-muted-foreground">Separação e envio de estoque para o CD do Mercado Livre.</p>
        </div>
        <div className="flex gap-2">
          <Link to="/full/importar">
            <Button>Importar do ML</Button>
          </Link>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Lista de remessas</CardTitle>
        </CardHeader>
        <CardContent>
          {isPending ? (
            <div className="h-64 flex items-center justify-center"><span className="animate-pulse rounded-full bg-muted w-8 h-8"></span></div>
          ) : remessas?.items.length ? (
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b border-border">
                  <th className="pb-3">Remessa ML</th>
                  <th className="pb-3">Status</th>
                  <th className="pb-3 text-center">Itens</th>
                  <th className="pb-3 text-right">Criado em</th>
                  <th className="pb-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody>
                {remessas.items.map((r) => (
                  <tr key={r.id} className="border-b border-border hover:bg-muted/50">
                    <td className="py-3 font-mono text-xs">{r.id_remessa_ml}</td>
                    <td className="py-3"><StatusBadge status={r.status_wms} /></td>
                    <td className="py-3 text-center">{r.qtd_itens_confirmados ?? 0} / {r.qtd_itens ?? 0}</td>
                    <td className="py-3 text-right text-xs">{new Date(r.criado_em).toLocaleString('pt-BR')}</td>
                    <td className="py-3 text-right">
                      <Link
                        to={String(r.id)}
                        className="inline-flex h-9 items-center rounded-md px-3 text-xs font-medium hover:bg-accent hover:text-accent-foreground"
                      >
                        Ver
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="h-64 flex flex-col items-center justify-center text-muted-foreground">
              Nenhuma remessa encontrada. Importe do Mercado Livre para começar.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
