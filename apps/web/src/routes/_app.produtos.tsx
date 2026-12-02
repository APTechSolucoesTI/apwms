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
  SlidersHorizontal,
  X,
  Boxes,
  Link2,
  MapPin,
} from 'lucide-react';
import { api } from '@/lib/api';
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
  formato: string;
  modo_separacao: string;
  localizacao_wms: string | null;
  saldo_fisico: number;
  saldo_virtual: number;
  imagem_url: string | null;
  mlb_ids: string[];
  atualizado_em: string;
};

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
  { chave: 'codigo', titulo: 'SKU / Código' },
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
    queryKey: ['produtos', params.toString()],
    queryFn: ({ signal }) => api<Resposta>(`/api/produtos?${params.toString()}`, { signal }),
    placeholderData: (anterior) => anterior,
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
    setSituacao('todos');
    setLocalizacaoStatus('');
    setDisponibilidade('');
    setMlb('');
    setImagem('');
    setLocalizacaoFiltro('');
    setPagina(1);
  }

  const temFiltro =
    termo || conexao || situacao !== 'todos' || localizacaoStatus || disponibilidade || mlb || imagem || localizacaoFiltro;

  const visivel = (chave: ChaveColuna) => colunas.includes(chave);
  const totalPaginas = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Produtos</h1>
          <p className="text-sm text-muted-foreground">
            {data?.total ?? 0} produto(s) no catálogo
            {data?.resumo && data.resumo.sem_localizacao > 0 && (
              <span className="text-warning-fg"> · {data.resumo.sem_localizacao} sem bin</span>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setMostrarColunas((v) => !v)}
            aria-expanded={mostrarColunas}
          >
            <SlidersHorizontal className="mr-1.5 size-4" aria-hidden="true" />
            Colunas
          </Button>
          {usuario?.papel === 'admin' && <Button
            variant="outline"
            size="sm"
            onClick={() => sincronizar.mutate()}
            disabled={sincronizar.isPending || !integracao?.chamadas_habilitadas}
          >
            <RefreshCw
              className={`mr-1.5 size-4 ${sincronizar.isPending ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Sincronizar
          </Button>}
        </div>
      </div>

      {/* Personalização de colunas */}
      {mostrarColunas && (
        <Card>
          <CardContent className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">Colunas exibidas:</span>
              {COLUNAS.filter((c) => !c.sempre).map((coluna) => {
                const ativa = colunas.includes(coluna.chave);
                return (
                  <button
                    key={coluna.chave}
                    type="button"
                    onClick={() =>
                      setColunas((atuais) =>
                        atuais.includes(coluna.chave)
                          ? atuais.filter((c) => c !== coluna.chave)
                          : [...atuais, coluna.chave],
                      )
                    }
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      ativa
                        ? 'border-primary bg-accent text-foreground'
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
                placeholder="Buscar por SKU, descrição, código de barras ou MLB…"
                className="pl-9"
                aria-label="Buscar produto"
              />
            </div>
            <Button type="submit" variant="outline" size="sm">
              Buscar
            </Button>
            {temFiltro && (
              <Button type="button" variant="ghost" size="sm" onClick={limparFiltros}>
                <X className="mr-1.5 size-4" aria-hidden="true" />
                Limpar
              </Button>
            )}
          </form>

          <div className="flex flex-wrap gap-2">
            {(integracao?.conexoes?.length ?? 0) > 1 && (
              <select
                value={conexao}
                onChange={(e) => {
                  setConexao(e.target.value);
                  setPagina(1);
                }}
                aria-label="Unidade"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">Qualquer localização</option>
              <option value="com">Com bin</option>
              <option value="sem">Sem bin</option>
            </select>

            <select
              value={disponibilidade}
              onChange={(e) => {
                setDisponibilidade(e.target.value as '' | 'disponivel' | 'zerado' | 'reservado');
                setPagina(1);
              }}
              aria-label="Disponibilidade"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              placeholder="Filtrar por bin…"
              aria-label="Filtrar por bin"
              className="h-8 w-40 text-xs"
            />
            <select value={imagem} onChange={(e) => {
              setImagem(e.target.value as '' | 'com' | 'sem');
              setPagina(1);
            }} aria-label="Fotografia" className="h-10 rounded-md border border-input bg-background px-2 text-xs sm:h-8">
              <option value="">Com ou sem foto</option>
              <option value="com">Com foto</option>
              <option value="sem">Sem foto</option>
            </select>
          </div>

          {data?.resumo && (
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span>
                <span className="font-semibold text-foreground">{data.resumo.total}</span> no filtro
              </span>
              {data.resumo.sem_localizacao > 0 && (
                <span className="flex items-center gap-1 text-warning-fg">
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  <span className="font-semibold">{data.resumo.sem_localizacao}</span> sem bin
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
            <div className="flex h-64 items-center justify-center">
              <span className="size-8 animate-pulse rounded-full bg-muted" />
            </div>
          ) : isError ? (
            <div role="alert" className="space-y-2 p-4 text-sm">
              <p>Não foi possível carregar o catálogo.</p>
              <Button variant="outline" onClick={() => void refetch()}>Tentar novamente</Button>
            </div>
          ) : !data?.items.length ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <Package className="size-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium">Nenhum produto encontrado</p>
              <p className="text-xs text-muted-foreground">
                {temFiltro
                  ? 'Ajuste os filtros ou limpe a busca para ver o catálogo completo.'
                  : 'Sincronize o Bling para importar o catálogo.'}
              </p>
              {temFiltro && (
                <Button variant="outline" size="sm" onClick={limparFiltros} className="mt-2">
                  Limpar filtros
                </Button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="w-12 pb-2" />
                    {visivel('codigo') && (
                      <th className="pb-2">
                        <button
                          type="button"
                          onClick={() => ordenarPor('codigo')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          SKU / Código
                          {orderBy === 'codigo' &&
                            (order === 'asc' ? (
                              <ArrowUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ArrowDown className="size-3" aria-hidden="true" />
                            ))}
                        </button>
                      </th>
                    )}
                    {visivel('nome') && (
                      <th className="pb-2">
                        <button
                          type="button"
                          onClick={() => ordenarPor('nome')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Descrição
                          {orderBy === 'nome' &&
                            (order === 'asc' ? (
                              <ArrowUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ArrowDown className="size-3" aria-hidden="true" />
                            ))}
                        </button>
                      </th>
                    )}
                    {visivel('localizacao') && (
                      <th className="pb-2">
                        <button
                          type="button"
                          onClick={() => ordenarPor('localizacao_wms')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Localização
                          {orderBy === 'localizacao_wms' &&
                            (order === 'asc' ? (
                              <ArrowUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ArrowDown className="size-3" aria-hidden="true" />
                            ))}
                        </button>
                      </th>
                    )}
                    {visivel('estoque') && (
                      <th className="pb-2 text-right">
                        <button
                          type="button"
                          onClick={() => ordenarPor('saldo_fisico')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Estoque
                          {orderBy === 'saldo_fisico' &&
                            (order === 'asc' ? (
                              <ArrowUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ArrowDown className="size-3" aria-hidden="true" />
                            ))}
                        </button>
                      </th>
                    )}
                    {visivel('mlb') && <th className="pb-2">MLBs</th>}
                    {visivel('situacao') && (
                      <th className="pb-2">
                        <button
                          type="button"
                          onClick={() => ordenarPor('situacao')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Situação
                          {orderBy === 'situacao' &&
                            (order === 'asc' ? (
                              <ArrowUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ArrowDown className="size-3" aria-hidden="true" />
                            ))}
                        </button>
                      </th>
                    )}
                    {visivel('atualizado') && (
                      <th className="pb-2 text-right">
                        <button
                          type="button"
                          onClick={() => ordenarPor('atualizado_em')}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          Atualizado
                          {orderBy === 'atualizado_em' &&
                            (order === 'asc' ? (
                              <ArrowUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ArrowDown className="size-3" aria-hidden="true" />
                            ))}
                        </button>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((p) => {
                    const fisico = Number(p.saldo_fisico ?? 0);
                    const disponivel = Number(p.saldo_virtual ?? 0);
                    return (
                      <tr key={p.id} className="border-b border-border hover:bg-muted/40">
                        <td className="py-2">
                          <Link to="/produtos/$id" params={{ id: p.id }}>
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
                          <td className="py-2">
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
                              className="line-clamp-2 hover:underline"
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
                                sem bin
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
                            <Badge variant={p.situacao === 'A' ? 'success' : 'danger'}>
                              {p.situacao === 'A' ? 'Ativo' : 'Inativo'}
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
          )}
        </CardContent>
      </Card>

      {/* Paginação */}
      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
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
              className="h-7 rounded-md border border-input bg-background px-2 text-xs"
            >
              {[25, 50, 100, 200].map((n) => (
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
              {pagina} de {totalPaginas}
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
        </div>
      )}
    </div>
  );
}
