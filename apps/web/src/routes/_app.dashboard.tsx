import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/common/status-badge';

export const Route = createFileRoute('/_app/dashboard')({
  component: DashboardPage,
});

function DashboardPage() {
  const { data: remessas, isPending } = useQuery({
    queryKey: ['remessas-full'],
    queryFn: async () => api<{ items: any[]; total: number }>('/api/remessas-full?pageSize=8'),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard Full</h1>
          <p className="text-sm text-muted-foreground">Acompanhe as remessas de separação e envio ao Mercado Livre.</p>
        </div>
        <Link to="/full">
          <Button>Nova remessa</Button>
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Total de remessas</CardTitle>
            <StatusBadge status="rascunho" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{remessas?.total ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Em separação</CardTitle>
            <StatusBadge status="separando" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-info">{remessas?.items.filter((r) => r.status_wms === 'separando').length ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Concluídas</CardTitle>
            <StatusBadge status="concluido" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-success">{remessas?.items.filter((r) => r.status_wms === 'concluido').length ?? 0}</div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Remessas recentes</CardTitle>
        </CardHeader>
        <CardContent>
          {isPending ? (
            <div className="h-40 flex items-center justify-center"><span className="animate-pulse rounded-full bg-muted w-8 h-8"></span></div>
          ) : remessas?.items.length ? (
            <div className="space-y-3">
              {remessas.items.map((r) => (
                <div key={r.id} className="flex items-center justify-between py-3 border-b border-border last:border-0">
                  <div>
                    <div className="font-medium text-sm">{r.id_remessa_ml}</div>
                    <div className="text-xs text-muted-foreground">{new Date(r.criado_em).toLocaleDateString('pt-BR')}</div>
                  </div>
                  <div className="text-right">
                    <StatusBadge status={r.status_wms} />
                    <div className="text-xs text-muted-foreground mt-1">{r.qtd_itens_confirmados ?? 0} / {r.qtd_itens ?? 0} itens</div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="h-40 flex flex-col items-center justify-center text-muted-foreground">
              Nenhuma remessa cadastrada.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
