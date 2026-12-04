import { Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Link2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';

type Produto = {
  id: string;
  codigo: string;
  nome: string;
  posicao_id?: string;
  origem?: string;
  quantidade?: string | number;
  quantidade_reservada?: string | number;
  quantidade_validada?: boolean;
};
type Paginado = { produtos: Produto[]; total: number; page: number; pageSize: number };
type Localizacao = { id: string; codigo: string; etiqueta: string | null; ativo: boolean; local_id: string };
type Local = { id: string; nome: string };
type Alteracao = { produtoId: string; localizacaoId: string; removerPosicao?: string };

const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
const selectClass = 'min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function useGerenciarVinculos() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ produtoId, localizacaoId, removerPosicao }: Alteracao) => {
      const caminho = `/api/produtos/${produtoId}/localizacoes`;
      return removerPosicao
        ? api(`${caminho}/${removerPosicao}`, { method: 'DELETE' })
        : api(caminho, { method: 'POST', body: { bin_id: localizacaoId } });
    },
    onSuccess: async (_dados, entrada) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['estoque-bins'] }),
        cache.invalidateQueries({ queryKey: ['estoque-produtos-localizacao'] }),
        cache.invalidateQueries({ queryKey: ['estoque-produtos-sem-localizacao'] }),
        cache.invalidateQueries({ queryKey: ['produto-localizacoes', entrada.produtoId] }),
        cache.invalidateQueries({ queryKey: ['produto', entrada.produtoId] }),
        cache.invalidateQueries({ queryKey: ['produtos'] }),
      ]);
      toast.success(entrada.removerPosicao ? 'Vínculo removido.' : 'Produto vinculado à localização.');
    },
  });
}

function useBuscaPaginada() {
  const [pagina, setPagina] = useState(1);
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  function buscar(event: FormEvent) {
    event.preventDefault();
    setTermo(busca.trim());
    setPagina(1);
  }
  return { pagina, setPagina, busca, setBusca, termo, buscar };
}

function Pesquisa({ pesquisa }: { pesquisa: ReturnType<typeof useBuscaPaginada> }) {
  const id = useId();
  return <form onSubmit={pesquisa.buscar} className="flex flex-wrap items-end gap-2">
    <div className="min-w-36 flex-1 space-y-1"><Label htmlFor={id}>Buscar por SKU ou descrição</Label><Input id={id} value={pesquisa.busca} onChange={e => pesquisa.setBusca(e.target.value)} type="search" maxLength={150} /></div>
    <Button type="submit" variant="outline">Buscar</Button>
  </form>;
}

function Paginacao({ dados, carregando, navegar }: { dados: Paginado; carregando: boolean; navegar: (p: number) => void }) {
  const paginas = Math.max(1, Math.ceil(dados.total / dados.pageSize));
  return <nav aria-label="Paginação dos produtos" className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
    <span role="status">{carregando ? 'Atualizando…' : `${numero.format(dados.total)} ${dados.total === 1 ? 'produto' : 'produtos'}`}</span>
    <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="icon" aria-label="Página anterior de produtos" disabled={carregando || dados.page <= 1} onClick={() => navegar(dados.page - 1)}><ChevronLeft className="size-4" /></Button>
      <span>Página {dados.page} de {paginas}</span>
      <Button type="button" variant="outline" size="icon" aria-label="Próxima página de produtos" disabled={carregando || dados.page >= paginas} onClick={() => navegar(dados.page + 1)}><ChevronRight className="size-4" /></Button>
    </div>
  </nav>;
}

function ProdutoLink({ item }: { item: Produto }) {
  return <div className="min-w-0 flex-1">
    <Link to="/produtos/$id" params={{ id: item.id }} className="break-words text-sm font-medium text-primary-strong hover:underline">{item.nome}</Link>
    <p className="break-words font-mono text-xs text-muted-foreground">{item.codigo}</p>
  </div>;
}

export function ProdutosDaLocalizacao({ localizacao, podeEditar, fechar }: { localizacao: Localizacao; podeEditar: boolean; fechar: () => void }) {
  const pesquisa = useBuscaPaginada();
  const dialog = useRef<HTMLDialogElement>(null);
  const titulo = useId();
  const [adicionar, setAdicionar] = useState(false);
  const [remover, setRemover] = useState<Produto>();
  const [buscaVinculo, setBuscaVinculo] = useState('');
  const [termoVinculo, setTermoVinculo] = useState('');
  const salvar = useGerenciarVinculos();

  useEffect(() => {
    const elemento = dialog.current;
    elemento?.showModal();
    return () => elemento?.close();
  }, []);

  const lista = useQuery({
    queryKey: ['estoque-produtos-localizacao', localizacao.id, pesquisa.termo, pesquisa.pagina],
    queryFn: ({ signal }) => api<Paginado>(`/api/estoque/bins/${localizacao.id}/produtos?` + new URLSearchParams({ search: pesquisa.termo, page: String(pesquisa.pagina) }), { signal }),
    placeholderData: keepPreviousData,
  });

  const opcoes = useQuery({
    queryKey: ['estoque-catalogo-vinculo', termoVinculo],
    queryFn: ({ signal }) => api<{ items: Produto[] }>('/api/produtos?' + new URLSearchParams({ search: termoVinculo, pageSize: '20', situacao: 'A' }), { signal }),
    enabled: adicionar && termoVinculo.length > 0,
  });

  function manterPagina() {
    if (pesquisa.pagina > 1 && lista.data?.produtos.length === 1) pesquisa.setPagina(pesquisa.pagina - 1);
  }

  return <dialog ref={dialog} aria-labelledby={titulo} onCancel={(e) => { e.preventDefault(); if (!salvar.isPending) fechar(); }}
    className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl space-y-4 overflow-y-auto rounded-xl border bg-card p-4 text-card-foreground shadow-card backdrop:bg-foreground/35 sm:p-6 dark:backdrop:bg-background/80">
    <div className="flex items-start justify-between gap-2">
      <div><h2 id={titulo} className="text-xl font-semibold">Produtos da localização</h2><p className="break-all font-mono text-sm text-muted-foreground">{localizacao.etiqueta ?? localizacao.codigo}</p></div>
      <Button type="button" size="icon" variant="ghost" aria-label="Fechar produtos da localização" disabled={salvar.isPending} onClick={fechar}><X className="size-4" /></Button>
    </div>
    <Pesquisa pesquisa={pesquisa} />
    {podeEditar && localizacao.ativo && <Button type="button" variant={adicionar ? 'ghost' : 'outline'} aria-expanded={adicionar} disabled={salvar.isPending} onClick={() => { setAdicionar(!adicionar); setRemover(undefined); salvar.reset(); }}><Link2 className="size-4" />{adicionar ? 'Fechar busca de vínculo' : 'Vincular produto'}</Button>}
    {adicionar && <div className="space-y-2 rounded-md border p-3">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setTermoVinculo(buscaVinculo.trim()); }}>
        <div className="min-w-36 flex-1 space-y-1"><Label htmlFor={`${titulo}-buscar-vinculo`}>Produto para vincular</Label><Input id={`${titulo}-buscar-vinculo`} type="search" maxLength={150} required value={buscaVinculo} onChange={e => setBuscaVinculo(e.target.value)} placeholder="SKU ou descrição" /></div>
        <Button type="submit" variant="outline">Buscar</Button>
      </form>
      {termoVinculo && opcoes.isPending && <p className="text-sm text-muted-foreground" role="status">Buscando produtos…</p>}
      {opcoes.isError && <p role="alert" className="text-sm text-danger-fg">Falha ao buscar produtos. <Button size="sm" type="button" variant="link" onClick={() => void opcoes.refetch()}>Tentar novamente</Button></p>}
      {opcoes.data?.items.length === 0 && <p className="text-sm text-muted-foreground">Nenhum produto ativo encontrado.</p>}
      {!!opcoes.data?.items.length && <ul className="max-h-52 divide-y overflow-y-auto">
        {opcoes.data.items.map(item => <li className="flex items-center gap-2 py-2" key={item.id}>
          <ProdutoLink item={item} />
          <Button type="button" size="sm" disabled={salvar.isPending} aria-label={`Vincular ${item.codigo}`} onClick={() => salvar.mutate({ produtoId: item.id, localizacaoId: localizacao.id }, { onSuccess: () => setAdicionar(false) })}>Vincular</Button>
        </li>)}
      </ul>}
    </div>}
    {lista.isPending && <p role="status">Carregando produtos…</p>}
    {lista.isError && <p role="alert" className="text-sm text-danger-fg">Não foi possível carregar os vínculos. <Button type="button" size="sm" variant="link" onClick={() => void lista.refetch()}>Tentar novamente</Button></p>}
    {lista.data && <>
      <Paginacao dados={lista.data} carregando={lista.isFetching} navegar={pesquisa.setPagina} />
      {lista.data.produtos.length ? <ul className="divide-y rounded-md border">
        {lista.data.produtos.map(item => <li className="flex flex-wrap items-center gap-3 p-3" key={item.posicao_id ?? item.id}>
          <ProdutoLink item={item} />
          <div className="text-xs text-muted-foreground">
            <Badge variant={item.origem === 'bling' ? 'outline' : 'neutral'}>{item.origem === 'bling' ? 'Bling' : 'WMS'}</Badge>
            <p className="mt-1">{item.quantidade_validada ? `${numero.format(Number(item.quantidade ?? 0))} un. confirmadas` : 'Saldo a conferir'}</p>
          </div>
          {podeEditar && item.posicao_id && <Button type="button" size="sm" variant="ghost" className="text-danger-fg" disabled={salvar.isPending} aria-label={`Remover vínculo de ${item.codigo}`} onClick={() => { setRemover(item); setAdicionar(false); salvar.reset(); }}>Remover vínculo</Button>}
        </li>)}
      </ul> : <p className="rounded-md border p-3 text-sm text-muted-foreground">{pesquisa.termo ? 'Nenhum produto corresponde à busca.' : 'Nenhum produto vinculado a esta localização.'}</p>}
    </>}
    {remover?.posicao_id && <section className="space-y-2 rounded-md border p-3" aria-label="Confirmar remoção do vínculo">
      <p className="text-sm">Remover <strong>{remover.codigo}</strong> desta localização?</p>
      {(Number(remover.quantidade ?? 0) !== 0 || Number(remover.quantidade_reservada ?? 0) !== 0) && <p className="text-sm text-muted-foreground">Transfira o saldo e libere as reservas antes de remover.</p>}
      <div className="flex gap-2">
        <Button type="button" variant="outline" disabled={salvar.isPending} onClick={() => { setRemover(undefined); salvar.reset(); }}>Cancelar</Button>
        <Button type="button" variant="destructive" disabled={salvar.isPending || Number(remover.quantidade ?? 0) !== 0 || Number(remover.quantidade_reservada ?? 0) !== 0} onClick={() => {
          salvar.mutate({ produtoId: remover.id, localizacaoId: localizacao.id, removerPosicao: remover.posicao_id }, { onSuccess: () => { setRemover(undefined); manterPagina(); } });
        }}>{salvar.isPending ? 'Removendo…' : 'Confirmar remoção'}</Button>
      </div>
    </section>}
    {salvar.isError && <p role="alert" className="text-sm text-danger-fg">{salvar.error.message}</p>}
  </dialog>;
}

export function ProdutosSemLocalizacao({ locais, podeEditar }: { locais: Local[]; podeEditar: boolean }) {
  const pesquisa = useBuscaPaginada();
  const [escolhido, setEscolhido] = useState<Produto>();
  const [identificador, setIdentificador] = useState('');
  const [etiqueta, setEtiqueta] = useState('');
  const [buscaLocal, setBuscaLocal] = useState('');
  const salvar = useGerenciarVinculos();
  const lista = useQuery({
    queryKey: ['estoque-produtos-sem-localizacao', pesquisa.termo, pesquisa.pagina],
    queryFn: ({ signal }) => api<Paginado>('/api/estoque/produtos-sem-localizacao?' + new URLSearchParams({ search: pesquisa.termo, page: String(pesquisa.pagina) }), { signal }),
    placeholderData: keepPreviousData,
  });
  const disponiveis = useQuery({
    queryKey: ['estoque-bins', 'vinculo', buscaLocal],
    queryFn: ({ signal }) => api<{ bins: Localizacao[] }>('/api/estoque/bins?' + new URLSearchParams({ ativo: 'true', search: buscaLocal, pageSize: '20' }), { signal }),
    enabled: Boolean(escolhido),
  });
  const nomeLocal = new Map(locais.map(({ id, nome }) => [id, nome]));
  return <Card>
    <CardHeader><CardTitle>Produtos sem localização</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <Pesquisa pesquisa={pesquisa} />
      {lista.isPending && <p role="status">Carregando produtos…</p>}
      {lista.isError && <p role="alert" className="text-sm text-danger-fg">Não foi possível carregar os produtos. <Button type="button" size="sm" variant="link" onClick={() => void lista.refetch()}>Tentar novamente</Button></p>}
      {lista.data && <>
        <Paginacao dados={lista.data} carregando={lista.isFetching} navegar={pesquisa.setPagina} />
        {lista.data.produtos.length ? <ul className="divide-y rounded-md border">
          {lista.data.produtos.map(item => <li key={item.id} className="flex items-center gap-3 p-3">
            <ProdutoLink item={item} />
            {podeEditar && <Button type="button" size="sm" variant="outline" disabled={salvar.isPending} onClick={() => { setEscolhido(item); setIdentificador(''); setEtiqueta(''); setBuscaLocal(''); salvar.reset(); }}>Vincular localização</Button>}
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">{pesquisa.termo ? 'Nenhum produto corresponde à busca.' : 'Todos os produtos têm localização.'}</p>}
      </>}
      {escolhido && <section className="space-y-3 rounded-md border p-3" aria-label={`Vincular localização de ${escolhido.codigo}`}>
        <p className="text-sm font-medium">Vincular {escolhido.nome}</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); setBuscaLocal(etiqueta.trim()); setIdentificador(''); }}>
          <div className="min-w-36 flex-1 space-y-1"><Label htmlFor="busca-local-disponivel">Identificador da etiqueta</Label><Input id="busca-local-disponivel" type="search" maxLength={150} value={etiqueta} onChange={e => setEtiqueta(e.target.value)} /></div>
          <Button type="submit" variant="outline">Buscar</Button>
        </form>
        {disponiveis.isPending && <p role="status" className="text-sm text-muted-foreground">Carregando localizações…</p>}
        {disponiveis.isError && <p role="alert" className="text-sm text-danger-fg">Não foi possível carregar as localizações. <Button type="button" size="sm" variant="link" onClick={() => void disponiveis.refetch()}>Tentar novamente</Button></p>}
        <div className="space-y-1">
          <Label htmlFor="vincular-local-disponivel">Localização</Label>
          <select id="vincular-local-disponivel" className={selectClass} value={identificador} onChange={e => setIdentificador(e.target.value)}>
            <option value="">Selecione uma localização</option>
            {disponiveis.data?.bins.map(item => <option key={item.id} value={item.id}>{[item.etiqueta ?? item.codigo, nomeLocal.get(item.local_id)].filter(Boolean).join(' · ')}</option>)}
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" disabled={salvar.isPending} onClick={() => { setEscolhido(undefined); salvar.reset(); }}>Cancelar</Button>
          <Button type="button" disabled={!identificador || salvar.isPending} onClick={() => salvar.mutate({ produtoId: escolhido.id, localizacaoId: identificador }, { onSuccess: () => { setEscolhido(undefined); if (pesquisa.pagina > 1 && lista.data?.produtos.length === 1) pesquisa.setPagina(pesquisa.pagina - 1); } })}>{salvar.isPending ? 'Vinculando…' : 'Confirmar vínculo'}</Button>
        </div>
        {salvar.isError && <p role="alert" className="text-sm text-danger-fg">{salvar.error.message}</p>}
      </section>}
    </CardContent>
  </Card>;
}
