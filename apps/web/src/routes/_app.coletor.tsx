import { createFileRoute, Link } from '@tanstack/react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, CircleAlert, ClipboardList, LockKeyhole, Package, ScanLine, Search, Truck, Warehouse, X } from 'lucide-react';
import { useState } from 'react';
import { z } from 'zod';
import { CarregandoColetor, EstadoColetor } from '@/components/coletor/estado-coletor';
import { FilaEstoqueColetor, OperacaoEstoqueColetor } from '@/components/coletor/estoque-coletor';
import { remessaAberta } from '@/components/coletor/separacao';
import { WizardSeparacao } from '@/components/coletor/wizard-separacao';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/common/status-badge';
import { ApiError } from '@/lib/api';
import { meQuery } from '@/lib/auth';
import { buscarPaginaRemessasFull } from '@/lib/remessas-full';

const parametros = z.object({
  remessa: z.uuid().optional().catch(undefined),
  busca: z.string().max(100).optional().catch(undefined),
  area: z.literal('estoque').optional().catch(undefined),
  operacao: z.uuid().optional().catch(undefined),
  produtoId: z.uuid().optional().catch(undefined),
});
const formatoData = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' });
const tamanhoPagina = 10;

export const Route = createFileRoute('/_app/coletor')({
  validateSearch: parametros,
  component: ColetorPage,
});

function ColetorPage() {
  const { remessa, busca, area, operacao, produtoId } = Route.useSearch();
  const navigate = Route.useNavigate();
  const usuario = useQuery(meQuery);
  const estoque = area === 'estoque';

  if (remessa) {
    return (
      <WizardSeparacao
        key={remessa}
        remessaId={remessa}
        voltarParaFila={() => void navigate({ search: { busca: busca || undefined }, replace: true })}
      />
    );
  }

  const voltarEstoque = () => void navigate({ search: { area: 'estoque', produtoId }, replace: true });
  if (estoque && operacao && usuario.data) {
    return <OperacaoEstoqueColetor key={operacao} id={operacao} empresaId={usuario.data.empresa_id} voltar={voltarEstoque} />;
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 sm:space-y-6">
      <header className="flex items-start gap-3 sm:gap-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary-strong text-primary-foreground sm:size-12">
          <ScanLine className="size-6" aria-hidden="true" />
        </span>
        <div>
          <h1 className="text-3xl leading-9 font-bold">Coletor</h1>
          <p className="mt-1 text-sm text-muted-foreground">Acesse a separação Full ou registre operações de estoque.</p>
        </div>
      </header>
      <nav aria-label="Áreas do coletor" className="inline-flex max-w-full flex-wrap gap-1 rounded-lg border bg-card p-1">
        <Button asChild variant={estoque ? 'ghost' : 'secondary'} className="min-h-11 px-3 sm:px-4">
          <Link to="/coletor" search={{ busca }} activeOptions={{ exact: true, includeSearch: true }} aria-current={estoque ? undefined : 'page'}>
            <Truck className="size-4" aria-hidden="true" /> Remessas Full
          </Link>
        </Button>
        <Button asChild variant={estoque ? 'secondary' : 'ghost'} className="min-h-11 px-3 sm:px-4">
          <Link to="/coletor" search={{ area: 'estoque', produtoId }} activeOptions={{ exact: true, includeSearch: true }} aria-current={estoque ? 'page' : undefined}>
            <Warehouse className="size-4" aria-hidden="true" /> Estoque
          </Link>
        </Button>
      </nav>
      {estoque ? (
        usuario.data ? <FilaEstoqueColetor key={`${usuario.data.empresa_id}/${produtoId ?? ''}`} empresaId={usuario.data.empresa_id}
          produtoId={produtoId} abrir={(id) => void navigate({ search: { area: 'estoque', operacao: id, produtoId } })} /> :
          usuario.isError ? <EstadoColetor erro icon={CircleAlert} titulo="Não foi possível carregar a empresa"
            descricao="Verifique a conexão e tente novamente."><Button variant="outline" onClick={() => void usuario.refetch()}>Tentar novamente</Button></EstadoColetor> :
            <CarregandoColetor mensagem="Carregando a empresa ativa…" />
      ) : <FilaRemessas busca={busca ?? ''} buscar={(texto) => void navigate({ search: { busca: texto || undefined }, replace: true })} />}
    </div>
  );
}

function FilaRemessas({ busca, buscar }: { busca: string; buscar: (texto: string) => void }) {
  const [rascunho, setRascunho] = useState({ busca, texto: busca });
  const textoBusca = rascunho.busca === busca ? rascunho.texto : busca;
  const fila = useInfiniteQuery({
    queryKey: ['remessas-full', 'fila-coletor', busca],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => buscarPaginaRemessasFull(pageParam, tamanhoPagina, busca, signal),
    getNextPageParam: ({ page, pageSize, total }) => page * pageSize < total ? page + 1 : undefined,
  });
  const remessas = [...new Map(fila.data?.pages.flatMap(({ items }) => items).map((remessa) => [remessa.id, remessa])).values()]
    .filter((remessa) => remessaAberta(remessa.status_wms))
    .sort((a, b) => Number(b.status_wms === 'separando') - Number(a.status_wms === 'separando'));
  const acessoNegado = fila.error instanceof ApiError && [401, 403].includes(fila.error.status);

  return (
      <section className="space-y-3" aria-labelledby="remessas-coletor">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="remessas-coletor" className="text-xl font-semibold">Fila de separação</h2>
          <form
            className="flex w-full gap-2 sm:w-auto"
            onSubmit={(event) => { event.preventDefault(); buscar(textoBusca.trim()); }}
          >
            <div className="relative min-w-0 flex-1 sm:w-56">
              <label htmlFor="buscar-remessa-coletor" className="sr-only">Número da remessa</label>
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input id="buscar-remessa-coletor" value={textoBusca} maxLength={100} placeholder="Número da remessa"
                onChange={(event) => setRascunho({ busca, texto: event.target.value })} className="h-11 pr-11 pl-9 sm:h-11" />
              {(textoBusca || busca) && (
                <Button type="button" variant="ghost" aria-label="Limpar busca de remessas" className="absolute inset-y-0 right-0 size-11 p-0"
                  onClick={() => { setRascunho({ busca: '', texto: '' }); buscar(''); }}>
                  <X className="size-4" aria-hidden="true" />
                </Button>
              )}
            </div>
            <Button type="submit" variant="outline" className="h-11 sm:h-11">Buscar</Button>
          </form>
        </div>

        {fila.isPending && <CarregandoColetor mensagem="Carregando remessas…" />}
        {fila.isError && !fila.data && (
          <EstadoColetor icon={acessoNegado ? LockKeyhole : CircleAlert} erro
            titulo={acessoNegado ? 'Acesso restrito' : 'Não foi possível carregar a fila'}
            descricao={acessoNegado ? 'Solicite acesso ao responsável pela operação.' : 'Verifique a conexão e tente carregar a fila novamente.'}>
            {!acessoNegado && <Button variant="outline" onClick={() => void fila.refetch()}>Tentar novamente</Button>}
          </EstadoColetor>
        )}
        {fila.data && remessas.length === 0 && (
          <EstadoColetor icon={ClipboardList}
            titulo={fila.hasNextPage ? 'Nenhuma remessa disponível nesta página' : busca ? 'Nenhuma remessa disponível para esta busca' : 'A fila está vazia'}
            descricao={fila.hasNextPage ? 'Carregue mais remessas para continuar a busca.' : busca ? 'Confira o número da remessa ou limpe a busca.' : 'As remessas abertas do Full aparecem aqui para separação.'}>
            {busca && !fila.hasNextPage && <Button variant="outline" onClick={() => { setRascunho({ busca: '', texto: '' }); buscar(''); }}>Limpar busca</Button>}
          </EstadoColetor>
        )}

        {remessas.length > 0 && (
          <ul className="grid gap-2.5 sm:grid-cols-2" aria-label="Remessas disponíveis">
            {remessas.map((remessa) => (
              <li key={remessa.id} className="min-w-0">
                <Card className="h-full p-0">
                  <Link to="/coletor" search={{ remessa: remessa.id, busca: busca || undefined }}
                    className="group flex min-h-24 items-center gap-3 rounded-lg p-3 hover:bg-muted/60 sm:p-4">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-navigation-active text-navigation-active-foreground">
                      <Package className="size-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-sm font-bold break-all">{remessa.id_remessa_ml}</span>
                        <StatusBadge status={remessa.status_wms} className={remessa.status_wms === 'rascunho' ? 'text-foreground' : undefined} />
                      </div>
                      <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                        <time dateTime={remessa.criado_em}>{formatoData.format(new Date(remessa.criado_em))}</time>
                        <span aria-hidden="true">·</span>
                        <span>{remessa.qtd_itens ?? 0} {remessa.qtd_itens === 1 ? 'item' : 'itens'}</span>
                      </p>
                    </div>
                    <ArrowRight className="size-5 shrink-0 text-primary-strong" aria-hidden="true" />
                  </Link>
                </Card>
              </li>
            ))}
          </ul>
        )}

        {fila.data && fila.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-fg">
            Não foi possível atualizar a fila.
            <Button variant="outline" onClick={() => void (fila.isFetchNextPageError ? fila.fetchNextPage() : fila.refetch())}>Tentar novamente</Button>
          </div>
        )}

        {fila.hasNextPage && !fila.isFetchNextPageError && (
          <Button variant="outline" className="h-11 w-full sm:w-auto" disabled={fila.isFetching}
            onClick={() => void fila.fetchNextPage()}>
            <ChevronDown className="size-4" aria-hidden="true" />
            {fila.isFetchingNextPage ? 'Carregando mais remessas…' : 'Carregar mais remessas'}
          </Button>
        )}
      </section>
  );
}
