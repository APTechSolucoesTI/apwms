import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw,
  Search,
  Package,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  Settings2,
  ChevronDown,
  ArrowUpDown,
  X,
  Boxes,
  Link2,
  MapPin,
  Printer,
} from 'lucide-react';
import { EstudioEtiquetas } from '@/components/etiquetas/estudio-etiquetas';
import type { ItemEtiqueta } from '@/lib/etiquetas';
import { api } from '@/lib/api';
import { PageHeading } from '@/components/layout/page-heading';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import { meQuery } from '@/lib/auth';

export const Route = createFileRoute('/_app/produtos')({
  component: ProdutosPage,
});

type Produto = {
  id: string;
  codigo: string;
  nome: string;
  sku?: string | null;
  gtin?: string | null;
  situacao: string;
  excluido_bling_em?: string | null;
  formato: string;
  modo_separacao: string;
  localizacao_wms: string | null;
  saldo_fisico: number;
  saldo_virtual: number;
  imagem_url: string | null;
  mlb_ids: string[];
  atualizado_em: string;
};

type EscopoCatalogo = 'operacional' | 'legado' | 'todos';

type Resposta = {
  items: Produto[];
  total: number;
  page: number;
  pageSize: number;
  resumo: { total: number; sem_localizacao: number; sem_mlb: number; zerados: number };
};

/** Colunas que o operador pode esconder. */
type ChaveColuna =
  | 'imagem'
  | 'codigo'
  | 'nome'
  | 'localizacao'
  | 'estoque'
  | 'mlb'
  | 'situacao'
  | 'atualizado';

const COLUNAS: { chave: ChaveColuna; titulo: string; sempre?: boolean }[] = [
  { chave: 'imagem', titulo: '', sempre: true },
  { chave: 'codigo', titulo: 'SKU / Código', sempre: true },
  { chave: 'nome', titulo: 'Descrição' },
  { chave: 'localizacao', titulo: 'Localização' },
  { chave: 'estoque', titulo: 'Estoque' },
  { chave: 'mlb', titulo: 'MLBs' },
  { chave: 'situacao', titulo: 'Situação' },
  { chave: 'atualizado', titulo: 'Atualizado' },
];

function ProdutosPage() {
  const queryClient = useQueryClient();
  const { data: usuario } = useQuery(meQuery);
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  const [conexao, setConexao] = useState('');
  const [catalogo, setCatalogo] = useState<EscopoCatalogo>('operacional');
  const [situacao, setSituacao] = useState<'A' | 'I' | 'todos'>('todos');
  const [localizacaoStatus, setLocalizacaoStatus] = useState<'' | 'com' | 'sem'>('');
  const [disponibilidade, setDisponibilidade] = useState<'' | 'disponivel' | 'zerado' | 'reservado'>('');
  const [mlb, setMlb] = useState<'' | 'com' | 'sem'>('');
  const [imagem, setImagem] = useState<'' | 'com' | 'sem'>('');
  const [localizacaoFiltro, setLocalizacaoFiltro] = useState('');
  const [orderBy, setOrderBy] = useState('nome');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [pagina, setPagina] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [colunas, setColunas] = useState<ChaveColuna[]>(
    COLUNAS.map((c) => c.chave).filter((c) => c !== 'imagem'),
  );
  const [mostrarColunas, setMostrarColunas] = useState(false);
  const [selecaoImpressao, setSelecaoImpressao] = useState({ pagina: '', ids: [] as string[] });
  const [loteImpressao, setLoteImpressao] = useState<ItemEtiqueta[]>();

  const { data: integracao } = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () =>
      api<{ chamadas_habilitadas: boolean; conexoes: { id: string; nome: string; conectado: boolean }[] }>(
        '/api/integrations/bling',
      ),
  });

  const params = new URLSearchParams({
    page: String(pagina),
    pageSize: String(pageSize),
    catalogo,
    situacao,
    orderBy,
    order,
  });
  if (termo) params.set('search', termo);
  if (conexao) params.set('integracaoId', conexao);
  if (localizacaoStatus) params.set('localizacaoStatus', localizacaoStatus);
  if (disponibilidade) params.set('disponibilidade', disponibilidade);
  if (mlb) params.set('mlb', mlb);
  if (imagem) params.set('imagem', imagem);
  if (localizacaoFiltro) params.set('localizacao', localizacaoFiltro);

  const { data, isPending, isFetching, isError, refetch } = useQuery({
    queryKey: ['produtos', catalogo, params.toString()],
    queryFn: ({ signal }) => api<Resposta>(`/api/produtos?${params.toString()}`, { signal }),
    placeholderData: (anterior, consulta) => consulta?.queryKey[1] === catalogo ? anterior : undefined,
  });

  const sincronizar = useMutation({
    mutationFn: async () => api('/api/integrations/bling/sync', { method: 'POST' }),
    onSuccess: () => {
      toast.success('Carga do catálogo enfileirada.');
      setTimeout(() => queryClient.invalidateQueries({ queryKey: ['produtos'] }), 8000);
    },
    onError: (error) => toast.error(error.message),
  });

  function buscar(e: React.FormEvent) {
    e.preventDefault();
    setPagina(1);
    setTermo(busca.trim());
  }

  function ordenarPor(coluna: string) {
    if (orderBy === coluna) setOrder(order === 'asc' ? 'desc' : 'asc');
    else {
      setOrderBy(coluna);
      setOrder('asc');
    }
    setPagina(1);
  }

  function limparFiltros() {
    setBusca('');
    setTermo('');
    setConexao('');
    setCatalogo('operacional');
    setSituacao('todos');
    setLocalizacaoStatus('');
    setDisponibilidade('');
    setMlb('');
    setImagem('');
    setLocalizacaoFiltro('');
    setPagina(1);
  }

  const filtrosAtivos = [catalogo !== 'operacional', termo, conexao, situacao !== 'todos', localizacaoStatus, disponibilidade, mlb, imagem, localizacaoFiltro]
    .filter(Boolean).length;
  const temFiltro = filtrosAtivos > 0;

  const visivel = (chave: ChaveColuna) => colunas.includes(chave);
  const totalPaginas = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const paginaImpressao = `${usuario?.empresa_id ?? ''}:${params}`;
  const selecionados = selecaoImpressao.pagina === paginaImpressao ? selecaoImpressao.ids : [];
  const imprimiveis = data?.items.filter((produto) => produto.situacao === 'A' && !produto.excluido_bling_em) ?? [];
  const itensImpressao = imprimiveis.filter((produto) => selecionados.includes(produto.id));
  const abrirImpressao = (produtos: Produto[]) => setLoteImpressao(produtos.map(({ id, codigo, nome }) => ({ id, codigo, descricao: nome })));

  return (
    <div className="mx-auto max-w-[90rem] space-y-5">
      <PageHeading
        title="Produtos"
        description="Consulte o catálogo, as localizações e os saldos de estoque."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMostrarColunas((v) => !v)}
              aria-expanded={mostrarColunas}
              aria-controls="colunas-catalogo"
            >
              <Settings2 className="size-4" aria-hidden="true" />
              Colunas
            </Button>
            {usuario?.papel === 'admin' && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => sincronizar.mutate()}
                disabled={sincronizar.isPending || !integracao?.chamadas_habilitadas}
              >
                <RefreshCw
                  className={`size-4 ${sincronizar.isPending ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {sincronizar.isPending ? 'Sincronizando…' : 'Sincronizar'}
              </Button>
            )}
          </div>
        }
      />
      {loteImpressao && <EstudioEtiquetas tipo="produto" itens={loteImpressao} fechar={() => setLoteImpressao(undefined)} />}

      {/* Personalização de colunas */}
      {mostrarColunas && (
        <Card>
          <CardContent id="colunas-catalogo" className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">Colunas exibidas:</span>
              {COLUNAS.filter((c) => !c.sempre).map((coluna) => {
                const ativa = colunas.includes(coluna.chave);
                return (
                  <button
                    key={coluna.chave}
                    type="button"
                    aria-pressed={ativa}
                    onClick={() =>
                      setColunas((atuais) =>
                        atuais.includes(coluna.chave)
                          ? atuais.filter((c) => c !== coluna.chave)
                          : [...atuais, coluna.chave],
                      )
                    }
                    className={`min-h-11 rounded-md border px-2.5 py-1 text-xs font-medium sm:min-h-8 transition-colors ${
                      ativa
                        ? 'border-primary bg-accent text-accent-foreground'
                        : 'border-border text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {coluna.titulo}
                  </button>
                );
              })}
              <span className="ml-auto text-xs text-muted-foreground">
                Clique para mostrar ou esconder
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Busca e filtros */}
      <Card>
        <CardContent className="space-y-3 p-4">
          <form onSubmit={buscar} className="flex flex-wrap gap-2">
            <div className="relative min-w-0 flex-1 basis-56">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar SKU, descrição ou MLB…"
                className="pl-9 sm:h-8"
                aria-label="Buscar produto por SKU, descrição, código de barras ou MLB"
              />
            </div>
            <Button type="submit" variant="outline" size="sm">
              Buscar
            </Button>
            {(temFiltro || busca) && (
              <Button type="button" variant="ghost" size="sm" onClick={limparFiltros}>
                <X className="size-4" aria-hidden="true" />
                {temFiltro ? `Limpar (${filtrosAtivos})` : 'Limpar'}
              </Button>
            )}
          </form>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="escopo-catalogo" className="text-xs font-medium">Catálogo</label>
            <select
              id="escopo-catalogo"
              value={catalogo}
              onChange={(event) => {
                const escopo = event.target.value as EscopoCatalogo;
                setCatalogo(escopo);
                if (escopo === 'legado') setConexao('');
                setPagina(1);
              }}
              className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
            >
              <option value="operacional">Operacional</option>
              <option value="legado">Cópias anteriores</option>
              <option value="todos">Todos</option>
            </select>
          </div>

          <details className="group">
            <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-muted sm:min-h-8">
              Filtros <ChevronDown className="size-4 group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="flex flex-wrap gap-2 pt-3">
              {catalogo !== 'legado' && (integracao?.conexoes?.length ?? 0) > 1 && (
                <select
                  value={conexao}
                  onChange={(e) => {
                    setConexao(e.target.value);
                    setPagina(1);
                  }}
                  aria-label="Unidade"
                  className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
                >
                  <option value="">Todas as unidades</option>
                  {integracao?.conexoes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nome}
                    </option>
                  ))}
                </select>
              )}

              <select
                value={situacao}
                onChange={(e) => {
                  setSituacao(e.target.value as 'A' | 'I' | 'todos');
                  setPagina(1);
                }}
                aria-label="Situação"
                className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
              >
                <option value="todos">Ativos e inativos</option>
                <option value="A">Só ativos</option>
                <option value="I">Só inativos</option>
              </select>

              <select
                value={localizacaoStatus}
                onChange={(e) => {
                  setLocalizacaoStatus(e.target.value as '' | 'com' | 'sem');
                  setPagina(1);
                }}
                aria-label="Localização"
                className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
              >
                <option value="">Qualquer localização</option>
                <option value="com">Com localização</option>
                <option value="sem">Sem localização</option>
              </select>

              <select
                value={disponibilidade}
                onChange={(e) => {
                  setDisponibilidade(e.target.value as '' | 'disponivel' | 'zerado' | 'reservado');
                  setPagina(1);
                }}
                aria-label="Disponibilidade"
                className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
              >
                <option value="">Qualquer estoque</option>
                <option value="disponivel">Com saldo disponível</option>
                <option value="zerado">Saldo zerado</option>
                <option value="reservado">Totalmente reservado</option>
              </select>

              <select
                value={mlb}
                onChange={(e) => {
                  setMlb(e.target.value as '' | 'com' | 'sem');
                  setPagina(1);
                }}
                aria-label="MLBs"
                className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
              >
                <option value="">Com ou sem MLB</option>
                <option value="com">Com MLB vinculado</option>
                <option value="sem">Sem MLB</option>
              </select>

              <Input
                value={localizacaoFiltro}
                onChange={(e) => {
                  setLocalizacaoFiltro(e.target.value);
                  setPagina(1);
                }}
                placeholder="Filtrar por localização…"
                aria-label="Filtrar por localização"
                className="h-11 w-40 text-xs sm:h-8"
              />
              <select value={imagem} onChange={(e) => {
                setImagem(e.target.value as '' | 'com' | 'sem');
                setPagina(1);
              }} aria-label="Fotografia" className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8">
                <option value="">Com ou sem foto</option>
                <option value="com">Com foto</option>
                <option value="sem">Sem foto</option>
              </select>
            </div>
          </details>

          {data?.resumo && (
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span>
                <span className="font-semibold text-foreground">{data.resumo.total}</span> no filtro
              </span>
              {data.resumo.sem_localizacao > 0 && (
                <span className="flex items-center gap-1 text-warning-fg">
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  <span className="font-semibold">{data.resumo.sem_localizacao}</span> sem localização
                </span>
              )}
              {data.resumo.sem_mlb > 0 && (
                <span className="flex items-center gap-1">
                  <Link2 className="size-3.5" aria-hidden="true" />
                  <span className="font-semibold text-foreground">{data.resumo.sem_mlb}</span> sem MLB
                </span>
              )}
              {data.resumo.zerados > 0 && (
                <span className="flex items-center gap-1">
                  <Package className="size-3.5" aria-hidden="true" />
                  <span className="font-semibold text-foreground">{data.resumo.zerados}</span> zerados
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Tabela */}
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
            <div role="status" className="space-y-3">
              <span className="sr-only">Carregando catálogo</span>
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : isError ? (
            <div role="alert" className="space-y-2 p-4 text-sm">
              <p>Não foi possível carregar o catálogo.</p>
              <Button variant="outline" onClick={() => void refetch()}>Tentar novamente</Button>
            </div>
          ) : !data?.items.length ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <Package className="size-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium">
                {catalogo === 'legado' && filtrosAtivos === 1 ? 'Nenhuma cópia anterior encontrada' : 'Nenhum produto encontrado'}
              </p>
              <p className="text-xs text-muted-foreground">
                {temFiltro
                  ? 'Altere os filtros para consultar outros produtos.'
                  : 'Sincronize o Bling para importar o catálogo.'}
              </p>
              {temFiltro && (
                <Button variant="outline" size="sm" onClick={limparFiltros} className="mt-2">
                  Limpar filtros
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
            {itensImpressao.length > 0 && !isFetching && <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => abrirImpressao(itensImpressao)}><Printer className="size-4" aria-hidden="true" /> Imprimir selecionados ({itensImpressao.length})</Button>
              <Button size="sm" variant="ghost" onClick={() => setSelecaoImpressao({ pagina: paginaImpressao, ids: [] })}>Limpar seleção</Button>
            </div>}
            <div className="max-h-[calc(100dvh-16rem)] overflow-auto rounded-md border" tabIndex={0} aria-label="Tabela do catálogo com rolagem">
              <table className="data-table min-w-[46rem]">
                <thead>
                  <tr>
                    <th scope="col" className="w-16">
                      <input type="checkbox" className="size-4 accent-primary" aria-label="Selecionar os produtos ativos desta página"
                        ref={(elemento) => { if (elemento) elemento.indeterminate = itensImpressao.length > 0 && itensImpressao.length < imprimiveis.length; }}
                        disabled={isFetching || imprimiveis.length === 0} checked={imprimiveis.length > 0 && itensImpressao.length === imprimiveis.length}
                        onChange={(evento) => setSelecaoImpressao({ pagina: paginaImpressao, ids: evento.target.checked ? imprimiveis.map(({ id }) => id) : [] })} />
                    </th>
                    <th scope="col" className="w-12"><span className="sr-only">Foto</span></th>
                    {visivel('codigo') && (
                      <th scope="col" className="left-0 z-20 max-sm:shadow-[1px_0_var(--border)]" aria-sort={orderBy === 'codigo' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => ordenarPor('codigo')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          SKU / Código
                          {orderBy === 'codigo'
                            ? (order === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />)
                            : <ArrowUpDown className="size-3" aria-hidden="true" />}
                        </button>
                      </th>
                    )}
                    {visivel('nome') && (
                      <th scope="col" aria-sort={orderBy === 'nome' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => ordenarPor('nome')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Descrição
                          {orderBy === 'nome'
                            ? (order === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />)
                            : <ArrowUpDown className="size-3" aria-hidden="true" />}
                        </button>
                      </th>
                    )}
                    {visivel('localizacao') && (
                      <th scope="col" aria-sort={orderBy === 'localizacao_wms' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => ordenarPor('localizacao_wms')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Localização
                          {orderBy === 'localizacao_wms'
                            ? (order === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />)
                            : <ArrowUpDown className="size-3" aria-hidden="true" />}
                        </button>
                      </th>
                    )}
                    {visivel('estoque') && (
                      <th scope="col" className="text-right" aria-sort={orderBy === 'saldo_fisico' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => ordenarPor('saldo_fisico')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Estoque
                          {orderBy === 'saldo_fisico'
                            ? (order === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />)
                            : <ArrowUpDown className="size-3" aria-hidden="true" />}
                        </button>
                      </th>
                    )}
                    {visivel('mlb') && <th scope="col">MLBs</th>}
                    {visivel('situacao') && (
                      <th scope="col" aria-sort={orderBy === 'situacao' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => ordenarPor('situacao')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Situação
                          {orderBy === 'situacao'
                            ? (order === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />)
                            : <ArrowUpDown className="size-3" aria-hidden="true" />}
                        </button>
                      </th>
                    )}
                    {visivel('atualizado') && (
                      <th scope="col" className="text-right" aria-sort={orderBy === 'atualizado_em' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => ordenarPor('atualizado_em')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Atualizado
                          {orderBy === 'atualizado_em'
                            ? (order === 'asc' ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />)
                            : <ArrowUpDown className="size-3" aria-hidden="true" />}
                        </button>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((p) => {
                    const fisico = Number(p.saldo_fisico ?? 0);
                    const disponivel = Number(p.saldo_virtual ?? 0);
                    const podeImprimir = p.situacao === 'A' && !p.excluido_bling_em;
                    return (
                      <tr key={p.id} className="group/row">
                        <td>
                          <div className="flex items-center gap-1">
                            <input type="checkbox" className="size-4 accent-primary" aria-label={'Selecionar produto ' + p.codigo}
                              disabled={isFetching || !podeImprimir} checked={selecionados.includes(p.id)}
                              onChange={(evento) => setSelecaoImpressao({ pagina: paginaImpressao, ids: evento.target.checked ? [...selecionados, p.id] : selecionados.filter((id) => id !== p.id) })} />
                            {podeImprimir && <Button type="button" size="icon" variant="ghost" aria-label={'Imprimir etiqueta ' + p.codigo} disabled={isFetching}
                              onClick={() => abrirImpressao([p])}><Printer className="size-4" aria-hidden="true" /></Button>}
                          </div>
                        </td>
                        <td className="py-2">
                          <Link to="/produtos/$id" params={{ id: p.id }} aria-label={`Ver produto ${p.codigo}`}>
                            {p.imagem_url ? (
                              <img
                                src={p.imagem_url}
                                alt=""
                                loading="lazy"
                                className="size-9 rounded-md border border-border bg-white object-contain"
                              />
                            ) : (
                              <span className="flex size-9 items-center justify-center rounded-md border border-dashed border-border">
                                <Package className="size-4 text-muted-foreground" aria-hidden="true" />
                              </span>
                            )}
                          </Link>
                        </td>
                        {visivel('codigo') && (
                          <td className="sticky left-0 bg-card py-2 group-hover/row:bg-muted max-sm:shadow-[1px_0_var(--border)]">
                            <Link
                              to="/produtos/$id"
                              params={{ id: p.id }}
                              className="font-mono text-xs hover:underline"
                            >
                              {p.codigo}
                            </Link>
                            {p.gtin && (
                              <div className="font-mono text-[11px] text-muted-foreground">
                                {p.gtin}
                              </div>
                            )}
                          </td>
                        )}
                        {visivel('nome') && (
                          <td className="max-w-md py-2">
                            <Link
                              to="/produtos/$id"
                              params={{ id: p.id }}
                              className="line-clamp-2 hover:underline" title={p.nome.trim()}
                            >
                              {p.nome.trim()}
                            </Link>
                            {p.formato === 'E' && (
                              <Badge variant="outline" className="ml-2">
                                <Boxes className="mr-1 size-3" aria-hidden="true" />
                                Kit
                              </Badge>
                            )}
                          </td>
                        )}
                        {visivel('localizacao') && (
                          <td className="py-2">
                            {p.localizacao_wms ? (
                              <span className="inline-flex items-center gap-1 font-mono text-xs">
                                <MapPin className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                {p.localizacao_wms}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-warning-fg">
                                <AlertTriangle className="size-3.5" aria-hidden="true" />
                                Sem localização
                              </span>
                            )}
                          </td>
                        )}
                        {visivel('estoque') && (
                          <td className="py-2 text-right">
                            <div className="text-xs">
                              <span
                                className={`font-semibold ${disponivel > 0 ? '' : disponivel < 0 ? 'text-danger-fg' : 'text-muted-foreground'}`}
                              >
                                {disponivel}
                              </span>
                              <span className="text-muted-foreground"> disp.</span>
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {fisico} físico · {Math.max(fisico - disponivel, 0)} res.
                            </div>
                          </td>
                        )}
                        {visivel('mlb') && (
                          <td className="py-2">
                            {p.mlb_ids?.length ? (
                              <span className="font-mono text-xs">
                                {p.mlb_ids.length > 1
                                  ? `${p.mlb_ids.length} anúncios`
                                  : p.mlb_ids[0]}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </td>
                        )}
                        {visivel('situacao') && (
                          <td className="py-2">
                            <Badge variant={p.situacao === 'A' ? 'success' : 'neutral'}>
                              {p.excluido_bling_em ? 'Excluído no Bling' : p.situacao === 'A' ? 'Ativo' : 'Inativo'}
                            </Badge>
                          </td>
                        )}
                        {visivel('atualizado') && (
                          <td className="py-2 text-right text-xs text-muted-foreground">
                            {new Date(p.atualizado_em).toLocaleDateString('pt-BR')}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Paginação */}
      {data && data.total > 0 && (
        <nav aria-label="Paginação do catálogo" className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              {(data.page - 1) * data.pageSize + 1}–
              {Math.min(data.page * data.pageSize, data.total)} de {data.total}
            </span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPagina(1);
              }}
              aria-label="Itens por página"
              className="h-11 rounded-md border border-input bg-background px-2 text-xs sm:h-8"
            >
              {[10, 20, 30, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n} por página
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPagina((p) => Math.max(1, p - 1))}
              disabled={pagina <= 1}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Anterior
            </Button>
            <span className="text-xs text-muted-foreground">
              Página {pagina} de {totalPaginas}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPagina((p) => Math.min(totalPaginas, p + 1))}
              disabled={pagina >= totalPaginas}
            >
              Próxima
              <ChevronRight className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
