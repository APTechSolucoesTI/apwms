import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Package, Link2, CheckCircle2, CircleAlert, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/dashboard')({
  component: DashboardPage,
});

type BlingStatus = {
  conectado: boolean;
  conexoes: { id: string; nome: string; conectado: boolean }[];
  ultima_sincronizacao: { status: string; total_sincronizado: number; total_erro: number; erro: string | null; iniciado_em: string } | null;
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
};

function DashboardPage() {
  const { data: remessas, isPending } = useQuery({
    queryKey: ['remessas-full'],
    queryFn: async () => api<{ items: any[]; total: number }>('/api/remessas-full?pageSize=8'),
    refetchInterval: 30000,
  });

  const { data: bling } = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () => api<BlingStatus>('/api/integrations/bling'),
    refetchInterval: 30000,
  });

  const sync = bling?.ultima_sincronizacao;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard Full</h1>
          <p className="text-sm text-muted-foreground">
            Acompanhe as remessas de separação e envio ao Mercado Livre.
          </p>
        </div>
        <Link to="/full">
          <Button>Nova remessa</Button>
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Bling</CardTitle>
            {bling?.conectado ? (
              <Badge variant="success">
                <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                Conectado
              </Badge>
            ) : (
              <Badge variant="danger">
                <CircleAlert className="mr-1 size-3.5" aria-hidden="true" />
                Desconectado
              </Badge>
            )}
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{bling?.catalogo.produtos ?? 0}</div>
            <p className="text-xs text-muted-foreground">
              {bling?.catalogo.kits ?? 0} kit(s) · {bling?.catalogo.anuncios_mlb ?? 0} vínculo(s) MLB
            </p>
            {(bling?.conexoes?.length ?? 0) > 1 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {bling?.conexoes.filter((c) => c.conectado).length ?? 0} de {bling?.conexoes.length}{' '}
                conexões autorizadas
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Última sincronização</CardTitle>
            {sync && (
              <RefreshCw
                className={`size-4 text-muted-foreground ${sync.status === 'processando' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            )}
          </CardHeader>
          <CardContent>
            <div className="text-sm font-semibold">
              {sync ? (sync.status === 'concluido' ? 'Concluída' : sync.status === 'processando' ? 'Em andamento' : 'Com erro') : '—'}
            </div>
            <p className="text-xs text-muted-foreground">
              {sync
                ? `${sync.total_sincronizado} produto(s) · ${sync.total_erro} erro(s)`
                : 'Sincronize o catálogo para começar.'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Em separação</CardTitle>
            <StatusBadge status="separando" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-info">
              {remessas?.items.filter((r) => r.status_wms === 'separando').length ?? 0}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Concluídas</CardTitle>
            <StatusBadge status="concluido" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-success">
              {remessas?.items.filter((r) => r.status_wms === 'concluido').length ?? 0}
            </div>
          </CardContent>
        </Card>
      </div>

      {!bling?.conectado && (
        <Card className="border-warning/40 bg-warning-bg">
          <CardContent className="flex flex-col items-start gap-3 p-4 sm:flex-row sm:items-center">
            <Link2 className="size-5 shrink-0 text-warning-fg" aria-hidden="true" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-warning-fg">
                Bling ainda não está conectado.
              </p>
              <p className="text-xs text-warning-fg">
                Conecte a conta para importar produtos, kits, estoque e o vínculo MLB ↔ SKU.
              </p>
            </div>
            <Link to="/settings/integracao">
              <Button variant="outline" size="sm">
                <Package className="mr-1.5 size-4" aria-hidden="true" />
                Conectar agora
              </Button>
            </Link>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Remessas recentes</CardTitle>
        </CardHeader>
        <CardContent>
          {isPending ? (
            <div className="flex h-40 items-center justify-center">
              <span className="size-8 animate-pulse rounded-full bg-muted"></span>
            </div>
          ) : remessas?.items.length ? (
            <div className="space-y-3">
              {remessas.items.map((r) => (
                <div key={r.id} className="flex items-center justify-between border-b border-border py-3 last:border-0">
                  <div>
                    <div className="text-sm font-medium">{r.id_remessa_ml}</div>
                    <div className="text-xs text-muted-foreground">
                      {new Date(r.criado_em).toLocaleDateString('pt-BR')}
                    </div>
                  </div>
                  <div className="text-right">
                    <StatusBadge status={r.status_wms} />
                    <div className="mt-1 text-xs text-muted-foreground">
                      {r.qtd_itens_confirmados ?? 0} / {r.qtd_itens ?? 0} itens
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex h-40 flex-col items-center justify-center text-muted-foreground">
              <Package className="mb-2 size-8" aria-hidden="true" />
              Nenhuma remessa importada do Mercado Livre.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
