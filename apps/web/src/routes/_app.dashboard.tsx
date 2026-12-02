import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, ChevronRight, CircleAlert, Link2, Package, Truck } from 'lucide-react';
import { PageHeading } from '@/components/layout/page-heading';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { remessasFullQuery } from '@/lib/remessas-full';

export const Route = createFileRoute('/_app/dashboard')({
  component: DashboardPage,
});

type BlingStatus = {
  conectado: boolean;
  conexoes: { id: string; nome: string; conectado: boolean }[];
  ultima_sincronizacao: { status: string; total_sincronizado: number; total_erro: number } | null;
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
};

const numero = new Intl.NumberFormat('pt-BR');
const dataCurta = new Intl.DateTimeFormat('pt-BR');

function DashboardPage() {
  const remessas = useQuery({ ...remessasFullQuery(1, 8), refetchInterval: 30_000 });
  const bling = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: ({ signal }) => api<BlingStatus>('/api/integrations/bling', { signal }),
    refetchInterval: 30_000,
  });

  const resumo = bling.data?.catalogo;
  const sincronizacao = bling.data?.ultima_sincronizacao;
  const conectadas = bling.data?.conexoes.filter(({ conectado }) => conectado).length;
  const metricas = [
    { rotulo: 'Remessas cadastradas', valor: remessas.data?.total, carregando: remessas.isPending },
    { rotulo: 'Produtos no catálogo', valor: resumo?.produtos, carregando: bling.isPending },
    { rotulo: 'Kits no catálogo', valor: resumo?.kits, carregando: bling.isPending },
    { rotulo: 'Vínculos MLB', valor: resumo?.anuncios_mlb, carregando: bling.isPending },
  ];

  return (
    <div className="mx-auto max-w-[90rem] space-y-5">
      <PageHeading
        title="Visão geral"
        description="Acompanhe o catálogo e as remessas para o Mercado Livre."
        actions={
          <Button asChild>
            <Link to="/full">
              <Truck className="size-4" aria-hidden="true" /> Ver remessas Full
            </Link>
          </Button>
        }
      />

      <Card className="overflow-hidden">
        <dl className="grid grid-cols-2 sm:grid-cols-4">
          {metricas.map(({ rotulo, valor, carregando }, index) => (
            <div key={rotulo} className={`flex min-w-0 flex-col gap-2 p-4 sm:p-5 ${index % 2 ? 'border-l' : ''} ${index >= 2 ? 'border-t sm:border-t-0 sm:border-l' : ''}`}>
              <dt className="text-xs font-medium text-muted-foreground">{rotulo}</dt>
              <dd className="font-mono text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">
                {carregando ? (
                  <span role="status"><span className="sr-only">Carregando</span><Skeleton className="h-7 w-14" /></span>
                ) : valor === undefined ? (
                  <span aria-label="Indisponível">—</span>
                ) : numero.format(valor)}
              </dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(256px,0.65fr)] xl:grid-cols-[minmax(0,2fr)_minmax(288px,1fr)]">
        <Card>
          <CardHeader className="border-b">
            <CardTitle>Remessas recentes</CardTitle>
            <CardDescription>Últimos registros de separação e envio.</CardDescription>
          </CardHeader>
          {remessas.isPending ? (
            <div role="status" className="space-y-3 p-4">
              <span className="sr-only">Carregando remessas recentes</span>
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          ) : remessas.isError && !remessas.data ? (
            <CardContent className="space-y-2 pt-4" role="alert">
              <p>Não foi possível carregar as remessas.</p>
              <Button size="sm" variant="outline" onClick={() => void remessas.refetch()}>Tentar novamente</Button>
            </CardContent>
          ) : remessas.data?.items.length ? (
            <ul className="divide-y">
              {remessas.data.items.map((remessa) => (
                <li key={remessa.id}>
                  <Link
                    to="/full/$id"
                    params={{ id: remessa.id }}
                    className="grid min-h-16 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-2 hover:bg-muted/60"
                  >
                    <span className="min-w-0">
                      <span className="block font-mono text-xs font-semibold break-all">{remessa.id_remessa_ml}</span>
                      <time dateTime={remessa.criado_em} className="text-xs text-muted-foreground">{dataCurta.format(new Date(remessa.criado_em))}</time>
                    </span>
                    <span className="text-right">
                      <StatusBadge status={remessa.status_wms} />
                      <span className="mt-1 block text-xs text-muted-foreground tabular-nums">
                        {remessa.qtd_itens_confirmados ?? 0} / {remessa.qtd_itens ?? 0} itens
                      </span>
                    </span>
                    <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <CardContent className="grid min-h-44 place-items-center p-6 text-center">
              <div>
                <span className="mx-auto mb-3 grid size-10 place-items-center rounded-md bg-muted text-muted-foreground">
                  <Package aria-hidden="true" className="size-5" />
                </span>
                <p className="font-semibold">Nenhuma remessa cadastrada</p>
                <p className="mt-1 text-xs text-muted-foreground">Os registros aparecerão aqui assim que estiverem disponíveis.</p>
              </div>
            </CardContent>
          )}
        </Card>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>Integração Bling</CardTitle>
            <CardDescription>Conexão e atualização do catálogo.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {bling.isPending ? (
              <div role="status">
                <span className="sr-only">Carregando integração Bling</span>
                <Skeleton className="h-16" />
              </div>
            ) : bling.isError && !bling.data ? (
              <div className="space-y-2" role="alert">
                <p>Não foi possível consultar a integração.</p>
                <Button size="sm" variant="outline" onClick={() => void bling.refetch()}>Tentar novamente</Button>
              </div>
            ) : bling.data && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Conexão</span>
                  {bling.data.conectado ? (
                    <Badge variant="success" className="gap-1">
                      <CheckCircle2 className="size-3.5" aria-hidden="true" /> Conectado
                    </Badge>
                  ) : (
                    <Badge variant="warning" className="gap-1">
                      <CircleAlert className="size-3.5" aria-hidden="true" /> Desconectado
                    </Badge>
                  )}
                </div>
                {bling.data.conexoes.length > 1 && (
                  <p className="text-xs text-muted-foreground">{conectadas} de {bling.data.conexoes.length} conexões autorizadas</p>
                )}
                <div className="space-y-1 border-t pt-4">
                  <p className="font-medium">Última sincronização</p>
                  {sincronizacao ? (
                    <>
                      <Badge variant={sincronizacao.status === 'concluido' ? 'success' : sincronizacao.status === 'processando' ? 'info' : 'danger'}>
                        {sincronizacao.status === 'concluido' ? 'Concluída' : sincronizacao.status === 'processando' ? 'Em andamento' : 'Com erro'}
                      </Badge>
                      <p className="text-xs text-muted-foreground">
                        {numero.format(sincronizacao.total_sincronizado)} sincronizados · {numero.format(sincronizacao.total_erro)} com erro
                      </p>
                    </>
                  ) : <p className="text-xs text-muted-foreground">Nenhuma sincronização registrada.</p>}
                </div>
              </>
            )}
            <Button asChild variant="outline" size="sm" className="w-full justify-between">
              <Link to="/settings/integracao">
                <span className="inline-flex items-center gap-2"><Link2 aria-hidden="true" className="size-4" /> Ver integrações</span>
                <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
