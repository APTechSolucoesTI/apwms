import { createFileRoute, Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Plus, Search, Truck, X } from 'lucide-react';
import { PageHeading } from '@/components/layout/page-heading';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { remessasFullQuery } from '@/lib/remessas-full';
import { meQuery } from '@/lib/auth';
import { FullImportWizard } from '@/components/full-import-wizard';

export const Route = createFileRoute('/_app/full')({
  component: FullPage,
});

const pageSize = 10;
const dataCurta = new Intl.DateTimeFormat('pt-BR');

function FullPage() {
  const [importar, setImportar] = useState(false);
  const usuario = useQuery(meQuery);
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  const [pagina, setPagina] = useState(1);
  const remessas = useQuery({ ...remessasFullQuery(pagina, pageSize, termo), placeholderData: keepPreviousData });
  const atual = remessas.data?.page ?? pagina;
  const total = remessas.data?.total ?? 0;
  const paginas = Math.max(1, Math.ceil(total / pageSize));

  function buscar(termo: string) {
    setTermo(termo.trim());
    setPagina(1);
  }

  return (
    <div className="mx-auto max-w-[90rem] space-y-5">
      <PageHeading title="Remessas Full" description="Separe e acompanhe os envios de estoque para o Mercado Livre."
        actions={usuario.data?.papel === 'admin' && !importar ? <Button onClick={() => setImportar(true)}><Plus className="size-4" /> Nova remessa</Button> : null} />
      {importar && usuario.data?.papel === 'admin' && <FullImportWizard onClose={() => setImportar(false)} />}

      <Card>
        <CardHeader className="gap-3 border-b">
          <CardTitle>Lista de remessas</CardTitle>
          <form
            onSubmit={(event) => { event.preventDefault(); buscar(busca); }}
            className="flex flex-wrap items-center gap-2"
          >
            <label htmlFor="buscar-remessa" className="sr-only">Número da remessa</label>
            <div className="relative max-w-md flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                id="buscar-remessa"
                type="search"
                value={busca}
                onChange={(event) => setBusca(event.target.value)}
                placeholder="Número da remessa"
                className="min-w-0 pl-9 sm:h-8"
              />
            </div>
            <Button type="submit" size="sm" variant="outline">Buscar</Button>
            {(busca || termo) && (
              <Button type="button" size="sm" variant="ghost" onClick={() => { setBusca(''); buscar(''); }}>
                <X className="size-4" aria-hidden="true" /> Limpar
              </Button>
            )}
          </form>
        </CardHeader>
        {remessas.isPending ? (
          <CardContent role="status" className="space-y-3 pt-4">
            <span className="sr-only">Carregando remessas</span>
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </CardContent>
        ) : remessas.isError ? (
          <CardContent role="alert" className="space-y-2 pt-4">
            <p>Não foi possível carregar as remessas.</p>
            <Button size="sm" variant="outline" onClick={() => void remessas.refetch()}>Tentar novamente</Button>
          </CardContent>
        ) : remessas.data?.items.length ? (
          <>
            <nav aria-label="Paginação das remessas" className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
              <span role="status">
                {remessas.isFetching ? 'Atualizando remessas…' : `${(atual - 1) * pageSize + 1}–${Math.min(atual * pageSize, total)} de ${total}`}
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="icon" aria-label="Página anterior" disabled={remessas.isFetching || atual <= 1} onClick={() => setPagina(atual - 1)}>
                  <ChevronLeft className="size-4" aria-hidden="true" />
                </Button>
                <span>Página {atual} de {paginas}</span>
                <Button type="button" variant="ghost" size="icon" aria-label="Próxima página" disabled={remessas.isFetching || atual >= paginas} onClick={() => setPagina(atual + 1)}>
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Button>
              </div>
            </nav>
            <div className="max-h-[calc(100dvh-16rem)] overflow-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Remessa ML</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="text-right">Itens</th>
                    <th scope="col" className="hidden text-right sm:table-cell">Criada em</th>
                    <th scope="col" className="text-right">Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {remessas.data.items.map((remessa) => (
                    <tr key={remessa.id}>
                      <td className="font-mono font-medium break-all">{remessa.id_remessa_ml}</td>
                      <td><StatusBadge status={remessa.status_wms} /></td>
                      <td className="text-right whitespace-nowrap tabular-nums">{remessa.qtd_itens_confirmados ?? 0} / {remessa.qtd_itens ?? 0}</td>
                      <td className="hidden text-right whitespace-nowrap text-muted-foreground sm:table-cell">{dataCurta.format(new Date(remessa.criado_em))}</td>
                      <td className="text-right">
                        <Button asChild variant="ghost" size="icon">
                          <Link to="/full/$id" params={{ id: remessa.id }} aria-label={`Ver remessa ${remessa.id_remessa_ml}`}>
                            <Eye className="size-4" aria-hidden="true" />
                          </Link>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <CardContent className="grid min-h-44 place-items-center p-6 text-center">
            <div>
              <span className="mx-auto mb-3 grid size-10 place-items-center rounded-md bg-muted text-muted-foreground">
                <Truck className="size-5" aria-hidden="true" />
              </span>
              <p className="font-semibold">{termo ? 'Nenhuma remessa corresponde à busca' : 'Nenhuma remessa cadastrada'}</p>
              {termo && <p className="mt-1 text-xs text-muted-foreground">Confira o número informado ou limpe a busca.</p>}
            </div>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
