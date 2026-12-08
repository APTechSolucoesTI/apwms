import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, PackageSearch, Pencil, Plus, Printer } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { PageHeading } from '@/components/layout/page-heading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { meQuery } from '@/lib/auth';
import { ProdutosDaLocalizacao, ProdutosSemLocalizacao } from '@/components/estoque-produtos-localizacao';
import { EstudioEtiquetas } from '@/components/etiquetas/estudio-etiquetas';
import type { ItemEtiqueta } from '@/lib/etiquetas';

export const Route = createFileRoute('/_app/estoque')({ component: EstoquePage });

type Local = { id: string; parent_id: string | null; nome: string; tipo: string; ativo: boolean };
type Localizacao = {
  id: string; local_id: string; codigo: string; etiqueta: string | null;
  ativo: boolean; ordem_coleta: number; capacidade: number | null; total_produtos: number;
};
type ListaLocalizacoes = { bins: Localizacao[]; total: number; page: number; pageSize: number };
type Edicao = { tipo: 'local'; item?: Local } | { tipo: 'localizacao'; item?: Localizacao };

const selectClass = 'min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });

function caminho(id: string | null, locais: Map<string, Local>) {
  const partes: string[] = [];
  let atual = id ? locais.get(id) : undefined;
  while (atual) {
    partes.unshift(atual.nome);
    atual = atual.parent_id ? locais.get(atual.parent_id) : undefined;
  }
  return partes.join(' / ');
}

function EstoquePage() {
  const cache = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const podeEditar = me?.papel === 'admin';
  const [tab, setTab] = useState<'localizacoes' | 'locais' | 'sem-localizacao'>('localizacoes');
  const [consultar, setConsultar] = useState<Localizacao>();
  const [edicao, setEdicao] = useState<Edicao | null>(null);
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [ativo, setAtivo] = useState('todos');
  const [local, setLocal] = useState('');
  const [vinculo, setVinculo] = useState('');
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(1);
  const [selecaoImpressao, setSelecaoImpressao] = useState({ pagina: '', ids: [] as string[] });
  const [loteImpressao, setLoteImpressao] = useState<ItemEtiqueta[]>();

  const locais = useQuery({
    queryKey: ['estoque-locais'],
    queryFn: () => api<{ locais: Local[] }>('/api/estoque/locais'),
  });
  const mapa = new Map(locais.data?.locais.map((item) => [item.id, item]));
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (buscaAplicada) params.set('search', buscaAplicada);
  if (ativo !== 'todos') params.set('ativo', ativo);
  if (local) params.set('local_id', local);
  if (vinculo) params.set('vinculo', vinculo);
  const localizacoes = useQuery({
    queryKey: ['estoque-bins', params.toString()],
    queryFn: ({ signal }) => api<ListaLocalizacoes>('/api/estoque/bins?' + params.toString(), { signal }),
    enabled: tab === 'localizacoes',
    placeholderData: (anterior) => anterior,
  });
  const paginaImpressao = `${me?.empresa_id ?? ''}:${params}`;
  const selecionadas = selecaoImpressao.pagina === paginaImpressao ? selecaoImpressao.ids : [];
  const imprimiveis = localizacoes.data?.bins.filter((item) => item.ativo) ?? [];
  const itensImpressao = imprimiveis.filter((item) => selecionadas.includes(item.id));
  const imprimir = (itens: Localizacao[]) => setLoteImpressao(itens.map((item) => ({
    id: item.id, codigo: item.etiqueta ?? item.codigo, descricao: caminho(item.local_id, mapa),
  })));

  const paginas = Math.max(1, Math.ceil((localizacoes.data?.total ?? 0) / (localizacoes.data?.pageSize ?? 10)));
  useEffect(() => {
    if (!localizacoes.isFetching && localizacoes.data && page > paginas) setPage(paginas);
  }, [localizacoes.data, localizacoes.isFetching, page, paginas]);

  function buscar(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setBuscaAplicada(busca.trim());
  }

  const salvar = useMutation({
    mutationFn: async (form: HTMLFormElement) => {
      if (!edicao) return;
      const fd = new FormData(form);
      const get = (name: string) => String(fd.get(name) ?? '').trim();
      const base = edicao.tipo === 'localizacao' ? 'bins' : 'locais';
      const body = edicao.tipo === 'localizacao' ? {
        etiqueta: get('etiqueta'), local_id: get('local_id'),
        ordem_coleta: Number(get('ordem_coleta') || 0), capacidade: get('capacidade') ? Number(get('capacidade')) : null,
      } : { nome: get('nome'), ativo: fd.has('ativo'), tipo: get('tipo'), parent_id: get('parent_id') || null };
      const id = edicao.item?.id;
      await api('/api/estoque/' + base + (id ? '/' + id : ''), { method: id ? 'PATCH' : 'POST', body });
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['estoque-locais'] });
      void cache.invalidateQueries({ queryKey: ['estoque-bins'] });
      setEdicao(null);
      toast.success('Cadastro salvo.');
    },
  });

  const alterarSituacao = useMutation({
    mutationFn: (item: Localizacao) => api(`/api/estoque/bins/${item.id}`, { method: 'PATCH', body: { ativo: !item.ativo } }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['estoque-bins'] }); toast.success('Situação atualizada.'); },
    onError: (error) => toast.error(error.message),
  });
  const tabLocalizacoes = tab === 'localizacoes';
  const itensLocais = locais.data?.locais ?? [];
  const filtrosAtivos = [buscaAplicada, ativo !== 'todos', local, vinculo].filter(Boolean).length;
  function limparFiltros() {
    setBusca(''); setBuscaAplicada(''); setAtivo('todos'); setLocal(''); setVinculo(''); setPage(1);
  }
  const mudaAba = (proxima: typeof tab) => { salvar.reset(); setEdicao(null); setConsultar(undefined); setTab(proxima); };
  const abreEdicao = (proxima: Edicao) => { salvar.reset(); setEdicao(proxima); };
  return (
    <div className="mx-auto max-w-[90rem] space-y-5">
      <PageHeading
        title="Localizações"
        description="Gerencie os endereços físicos e os produtos vinculados."
        actions={podeEditar && tab !== 'sem-localizacao' && (
          <Button onClick={() => abreEdicao({ tipo: tabLocalizacoes ? 'localizacao' : 'local' })}>
            <Plus className="size-4" aria-hidden="true" /> {tabLocalizacoes ? 'Nova localização' : 'Novo local'}
          </Button>
        )}
      />
      {loteImpressao && <EstudioEtiquetas tipo="localizacao" itens={loteImpressao} fechar={() => setLoteImpressao(undefined)} />}
      <nav aria-label="Cadastros do estoque" className="flex flex-wrap gap-2 border-b border-border pb-2">
        <Button variant={tabLocalizacoes ? 'secondary' : 'ghost'} className="min-h-11" aria-pressed={tabLocalizacoes} onClick={() => mudaAba('localizacoes')}>Localizações</Button>
        <Button variant={tab === 'locais' ? 'secondary' : 'ghost'} className="min-h-11" aria-pressed={tab === 'locais'} onClick={() => mudaAba('locais')}>Locais de estoque</Button>
        <Button variant={tab === 'sem-localizacao' ? 'secondary' : 'ghost'} className="min-h-11" aria-pressed={tab === 'sem-localizacao'} onClick={() => mudaAba('sem-localizacao')}>Produtos sem localização</Button>
      </nav>

      {locais.isError && <p role="alert">Não foi possível carregar os locais. <button type="button" className="underline" onClick={() => void locais.refetch()}>Tentar novamente</button></p>}
      {edicao && <Card>
        <CardHeader><CardTitle>{edicao.item ? 'Editar' : 'Cadastrar'} {edicao.tipo === 'localizacao' ? 'localização' : 'local'}</CardTitle></CardHeader>
        <CardContent>
          <form key={edicao.tipo + ':' + (edicao.item?.id ?? 'novo')}
            onSubmit={(event) => { event.preventDefault(); if (!salvar.isPending) salvar.mutate(event.currentTarget); }}
            className="grid gap-4 sm:grid-cols-2">
            {edicao.tipo === 'localizacao' ? <>
              <div className="space-y-2"><Label htmlFor="estoque-etiqueta">Identificador da etiqueta existente</Label><Input id="estoque-etiqueta" name="etiqueta" required maxLength={200} defaultValue={edicao.item ? edicao.item.etiqueta ?? edicao.item.codigo : ''} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-local">Local</Label><select className={selectClass} required id="estoque-local" name="local_id" defaultValue={edicao.item?.local_id ?? ''}>
                <option value="" disabled>Selecione um local</option>{itensLocais.filter((item) => item.ativo || item.id === edicao.item?.local_id).map((item) => <option key={item.id} value={item.id}>{caminho(item.id, mapa)}</option>)}
              </select></div>
              <div className="space-y-2"><Label htmlFor="estoque-ordem">Ordem de coleta</Label><Input id="estoque-ordem" name="ordem_coleta" type="number" min="0" step="1" required defaultValue={edicao.item?.ordem_coleta ?? 0} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-capacidade">Capacidade</Label><Input id="estoque-capacidade" name="capacidade" type="number" min="0" step="0.001" defaultValue={edicao.item?.capacidade ?? ''} /></div>
            </> : <>
              <div className="space-y-2"><Label htmlFor="estoque-nome">Nome</Label><Input id="estoque-nome" name="nome" required maxLength={100} defaultValue={edicao.item?.nome} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-tipo">Tipo</Label><Input id="estoque-tipo" name="tipo" required maxLength={50} defaultValue={edicao.item?.tipo} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-pai">Local superior</Label><select className={selectClass} id="estoque-pai" name="parent_id" defaultValue={edicao.item?.parent_id ?? ''}>
                <option value="">Raiz do estoque</option>{itensLocais.filter((item) => item.id !== edicao.item?.id).map((item) => <option key={item.id} value={item.id}>{caminho(item.id, mapa)}</option>)}
              </select></div>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" name="ativo" defaultChecked={edicao.item?.ativo ?? true} className="size-4 accent-primary" /> Ativo
              </label>
            </>}
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <Button type="submit" disabled={salvar.isPending}>{salvar.isPending ? 'Salvando…' : 'Salvar'}</Button>
              <Button type="button" variant="outline" disabled={salvar.isPending} onClick={() => setEdicao(null)}>Cancelar</Button>
              {salvar.isError && <span role="alert" className="text-sm text-destructive">{salvar.error.message}</span>}
            </div>
          </form>
        </CardContent>
      </Card>}

      {tab === 'sem-localizacao' && <ProdutosSemLocalizacao locais={itensLocais} podeEditar={podeEditar} />}
      {tabLocalizacoes && <section className="space-y-3" aria-label="Listagem de localizações">
        <form onSubmit={buscar} className="grid gap-3 rounded-lg border bg-card p-4 shadow-card md:grid-cols-2">
          <div className="flex min-w-0 items-end gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor="filtro-localizacao">Identificador da etiqueta</Label>
              <Input id="filtro-localizacao" type="search" maxLength={150} value={busca} onChange={(e) => setBusca(e.target.value)} className="min-h-11" />
            </div>
            <Button type="submit" variant="outline" className="min-h-11">Buscar</Button>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="filtro-local">Local</Label>
              <select id="filtro-local" className={selectClass} value={local} onChange={(e) => { setLocal(e.target.value); setPage(1); }}>
                <option value="">Todos os locais</option>
                {itensLocais.map((item) => <option key={item.id} value={item.id}>{item.nome}</option>)}
              </select>
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="filtro-ativo">Situação</Label>
              <select id="filtro-ativo" className={selectClass} value={ativo} onChange={(e) => { setAtivo(e.target.value); setPage(1); }}>
                <option value="todos">Todas</option>
                <option value="true">Ativas</option>
                <option value="false">Inativas</option>
              </select>
            </div>
            <div className="col-span-2 min-w-0 space-y-1 sm:col-span-1">
              <Label htmlFor="filtro-vinculo">Produtos vinculados</Label>
              <select id="filtro-vinculo" className={selectClass} value={vinculo} onChange={(e) => { setVinculo(e.target.value); setPage(1); }}>
                <option value="">Todas</option>
                <option value="com">Com produtos</option>
                <option value="sem">Sem produtos</option>
              </select>
            </div>
          </div>
          {filtrosAtivos > 0 && <Button type="button" variant="ghost" className="justify-self-start" onClick={limparFiltros}>Limpar filtros ({filtrosAtivos})</Button>}
        </form>
        {localizacoes.isPending && <p role="status">Carregando localizações…</p>}
        {localizacoes.isError && <p role="alert">Não foi possível carregar as localizações. <button type="button" className="underline" onClick={() => void localizacoes.refetch()}>Tentar novamente</button></p>}
        {localizacoes.data && <>
          <nav aria-label="Paginação das localizações" className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span role="status">{localizacoes.isFetching ? 'Atualizando localizações…' : localizacoes.data.total ? `${(localizacoes.data.page - 1) * localizacoes.data.pageSize + 1}–${Math.min(localizacoes.data.page * localizacoes.data.pageSize, localizacoes.data.total)} de ${localizacoes.data.total}` : '0 localizações'}</span>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2"><span className="sr-only">Localizações por página</span><select className={selectClass} value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {[10, 20, 30, 50, 100].map(size => <option key={size} value={size}>{size} por página</option>)}
              </select></label>
              <Button size="icon" variant="outline" aria-label="Página anterior" disabled={page === 1 || localizacoes.isFetching} onClick={() => setPage(page - 1)}><ChevronLeft className="size-4" /></Button>
              <span className="whitespace-nowrap">{page} de {paginas}</span>
              <Button size="icon" variant="outline" aria-label="Próxima página" disabled={page >= paginas || localizacoes.isFetching} onClick={() => setPage(page + 1)}><ChevronRight className="size-4" /></Button>
            </div>
          </nav>
          {imprimiveis.length > 0 && !localizacoes.isFetching && <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={itensImpressao.length === imprimiveis.length}
                ref={(elemento) => { if (elemento) elemento.indeterminate = itensImpressao.length > 0 && itensImpressao.length < imprimiveis.length; }}
                onChange={(evento) => setSelecaoImpressao({ pagina: paginaImpressao, ids: evento.target.checked ? imprimiveis.map(({ id }) => id) : [] })} />
              Selecionar localizações ativas desta página
            </label>
            {!!itensImpressao.length && <Button size="sm" variant="outline" onClick={() => imprimir(itensImpressao)}><Printer className="size-4" aria-hidden="true" /> Imprimir selecionadas ({itensImpressao.length})</Button>}
          </div>}
          {localizacoes.data.bins.length ? <ul className="divide-y rounded-lg border border-border bg-card shadow-card">
            {localizacoes.data.bins.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-3 p-3 hover:bg-muted/40">
              <input type="checkbox" className="size-4 accent-primary" aria-label={'Selecionar localização ' + (item.etiqueta ?? item.codigo)}
                disabled={!item.ativo || localizacoes.isFetching} checked={selecionadas.includes(item.id)}
                onChange={(evento) => setSelecaoImpressao({ pagina: paginaImpressao, ids: evento.target.checked ? [...selecionadas, item.id] : selecionadas.filter((id) => id !== item.id) })} />
              <div className="min-w-0 flex-1 basis-44">
                <p className="break-words font-mono text-sm font-semibold">{item.etiqueta ?? item.codigo}</p>
                <p className="break-words text-xs text-muted-foreground">{caminho(item.local_id, mapa)} · Ordem {item.ordem_coleta}{item.capacidade != null && ` · Capacidade ${numero.format(item.capacidade)}`}</p>
              </div>
              <Button size="sm" variant="outline" aria-label={'Consultar produtos da localização ' + (item.etiqueta ?? item.codigo)} onClick={() => setConsultar(item)}>
                <PackageSearch className="size-4" aria-hidden="true" /> {numero.format(item.total_produtos ?? 0)} {item.total_produtos === 1 ? 'produto' : 'produtos'}
              </Button>
              <div className="flex items-center gap-1">
                {podeEditar
                  ? <Button size="sm" variant="ghost" disabled={alterarSituacao.isPending} aria-label={item.ativo ? 'Desativar localização ' + (item.etiqueta ?? item.codigo) : 'Ativar localização ' + (item.etiqueta ?? item.codigo)} onClick={() => alterarSituacao.mutate(item)}><Badge variant={item.ativo ? 'success' : 'neutral'}>{item.ativo ? 'Ativa' : 'Inativa'}</Badge></Button>
                  : <Badge variant={item.ativo ? 'success' : 'neutral'}>{item.ativo ? 'Ativa' : 'Inativa'}</Badge>}
                {item.ativo && <Button size="icon" variant="ghost" aria-label={'Imprimir etiqueta ' + (item.etiqueta ?? item.codigo)} disabled={localizacoes.isFetching} onClick={() => imprimir([item])}><Printer className="size-4" aria-hidden="true" /></Button>}
                {podeEditar && <Button size="icon" variant="ghost" aria-label={'Editar localização ' + (item.etiqueta ?? item.codigo)} onClick={() => abreEdicao({ tipo: 'localizacao', item })}><Pencil className="size-4" /></Button>}
              </div>
            </li>)}
          </ul> : <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">{filtrosAtivos ? 'Nenhuma localização corresponde aos filtros.' : 'Ainda não há localizações cadastradas.'}</p>}
        </>}
        {consultar && <ProdutosDaLocalizacao key={consultar.id} localizacao={consultar} podeEditar={podeEditar} fechar={() => setConsultar(undefined)} />}
      </section>}
      {tab === 'locais' && <section aria-label="Locais de estoque">
        {locais.isPending && <p role="status">Carregando locais…</p>}
        {locais.isSuccess && (itensLocais.length ? <ul className="divide-y rounded-lg border border-border bg-card shadow-card">
          {[...itensLocais].sort((a, b) => caminho(a.id, mapa).localeCompare(caminho(b.id, mapa), 'pt-BR')).map((item) => <li key={item.id} className="flex items-center justify-between gap-2 p-3 hover:bg-muted/40">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold">{caminho(item.id, mapa)}</p>
              <p className="text-xs text-muted-foreground">{item.tipo}</p>
            </div>
            <Badge variant={item.ativo ? 'success' : 'neutral'} className="ml-auto">{item.ativo ? 'Ativo' : 'Inativo'}</Badge>
            {podeEditar && <Button size="icon" variant="ghost" aria-label={'Editar local ' + item.nome} onClick={() => abreEdicao({ tipo: 'local', item })}><Pencil className="size-4" /></Button>}
          </li>)}
        </ul> : <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Ainda não há locais cadastrados.</p>)}
      </section>}
    </div>
  );
}
