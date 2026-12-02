import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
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
      </div>

      <p className="rounded-md border border-border bg-card p-4 text-sm text-muted-foreground">
        A sincronização automática aguarda um recurso oficial para consultar os envios planejados no Seller Center.
      </p>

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
                  <th className="hidden pb-3 text-right sm:table-cell">Criado em</th>
                  <th className="pb-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody>
                {remessas.items.map((r) => (
                  <tr key={r.id} className="border-b border-border hover:bg-muted/50">
                    <td className="break-all py-3 pr-2 font-mono text-xs">{r.id_remessa_ml}</td>
                    <td className="py-3"><StatusBadge status={r.status_wms} /></td>
                    <td className="py-3 text-center">{r.qtd_itens_confirmados ?? 0} / {r.qtd_itens ?? 0}</td>
                    <td className="hidden py-3 text-right text-xs sm:table-cell">{new Date(r.criado_em).toLocaleString('pt-BR')}</td>
                    <td className="py-3 text-right">
                      <Link
                        to="/full/$id"
                        params={{ id: String(r.id) }}
                        className="inline-flex min-h-11 items-center rounded-md px-2 text-xs sm:min-h-9 sm:px-3 font-medium hover:bg-accent hover:text-accent-foreground"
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
              Nenhuma remessa disponível.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
