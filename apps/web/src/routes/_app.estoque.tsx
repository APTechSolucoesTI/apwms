import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Pencil, Plus, Printer } from 'lucide-react';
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

export const Route = createFileRoute('/_app/estoque')({ component: EstoquePage });

type Local = { id: string; parent_id: string | null; nome: string; tipo: string; ativo: boolean };
type Bin = {
  id: string; local_id: string; codigo: string; nome: string; etiqueta: string | null;
  ativo: boolean; ordem_coleta: number; capacidade: number | null;
};
type ListaBins = { bins: Bin[]; total: number; page: number; pageSize: number };
type Edicao = { tipo: 'local'; item?: Local } | { tipo: 'bin'; item?: Bin };

const selectClass = 'min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function caminho(id: string | null, locais: Map<string, Local>) {
  const partes: string[] = [];
  let atual = id ? locais.get(id) : undefined;
  while (atual) {
    partes.unshift(atual.nome);
    atual = atual.parent_id ? locais.get(atual.parent_id) : undefined;
  }
  return partes.join(' / ');
}

async function imprimir(bin: Bin, local: string) {
  const janela = window.open('', '_blank', 'width=500,height=600');
  if (!janela) return toast.error('Permita a abertura da janela para imprimir a etiqueta.');
  janela.opener = null;
  const doc = janela.document;
  doc.title = 'Etiqueta BIN ' + bin.codigo;
  const style = doc.createElement('style');
  style.textContent = 'body{font:14px system-ui;margin:20px;color:#111827;background:white} h1,p{margin:0 0 8px} img{display:block;width:40mm;height:40mm} @media print{body{margin:0} button{display:none}}';
  const titulo = doc.createElement('h1');
  titulo.textContent = bin.codigo;
  const contexto = doc.createElement('p');
  contexto.textContent = local;
  const identificador = doc.createElement('p');
  const chave = bin.etiqueta ?? bin.codigo;
  identificador.textContent = chave;
  const qr = doc.createElement('img');
  qr.alt = 'QR Code da etiqueta ' + chave;
  const botao = doc.createElement('button');
  botao.textContent = 'Imprimir';
  botao.onclick = () => janela.print();
  doc.head.append(style);
  doc.body.append(titulo, contexto, qr, identificador, botao);
  try {
    const qrcode = await import('qrcode');
    qr.src = await qrcode.toDataURL(chave, { width: 420, errorCorrectionLevel: 'M' });
  } catch {
    janela.close();
    toast.error('Não foi possível gerar o QR Code da etiqueta.');
  }
}

function EstoquePage() {
  const cache = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const podeEditar = me?.papel === 'admin';
  const [tab, setTab] = useState<'bins' | 'locais'>('bins');
  const [edicao, setEdicao] = useState<Edicao | null>(null);
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [ativo, setAtivo] = useState('todos');
  const [local, setLocal] = useState('');
  const [page, setPage] = useState(1);

  const locais = useQuery({
    queryKey: ['estoque-locais'],
    queryFn: () => api<{ locais: Local[] }>('/api/estoque/locais'),
  });
  const mapa = new Map(locais.data?.locais.map((item) => [item.id, item]));
  const params = new URLSearchParams({ page: String(page) });
  if (buscaAplicada) params.set('search', buscaAplicada);
  if (ativo !== 'todos') params.set('ativo', ativo);
  if (local) params.set('local_id', local);
  const bins = useQuery({
    queryKey: ['estoque-bins', params.toString()],
    queryFn: ({ signal }) => api<ListaBins>('/api/estoque/bins?' + params.toString(), { signal }),
    enabled: tab === 'bins',
    placeholderData: (anterior) => anterior,
  });

  const paginas = Math.max(1, Math.ceil((bins.data?.total ?? 0) / (bins.data?.pageSize ?? 10)));
  useEffect(() => {
    if (!bins.isFetching && bins.data && page > paginas) setPage(paginas);
  }, [bins.data, bins.isFetching, page, paginas]);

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
      const comuns = { nome: get('nome'), ativo: fd.has('ativo') };
      const base = edicao.tipo === 'bin' ? 'bins' : 'locais';
      const body = edicao.tipo === 'bin' ? {
        ...comuns,
        codigo: get('codigo'), etiqueta: get('etiqueta') || null, local_id: get('local_id'),
        ordem_coleta: Number(get('ordem_coleta') || 0), capacidade: get('capacidade') ? Number(get('capacidade')) : null,
      } : { ...comuns, tipo: get('tipo'), parent_id: get('parent_id') || null };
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

  const tabBins = tab === 'bins';
  const itensLocais = locais.data?.locais ?? [];
  const mudaAba = (proxima: typeof tab) => { salvar.reset(); setEdicao(null); setTab(proxima); };
  const abreEdicao = (proxima: Edicao) => { salvar.reset(); setEdicao(proxima); };
  return (
    <div className="mx-auto max-w-[90rem] space-y-5">
      <PageHeading
        title="Estoque físico"
        description="Gerencie os endereços de armazenagem e as etiquetas dos BINS."
        actions={podeEditar && (
          <Button onClick={() => abreEdicao({ tipo: tabBins ? 'bin' : 'local' })}>
            <Plus className="size-4" aria-hidden="true" /> {tabBins ? 'Novo BIN' : 'Novo local'}
          </Button>
        )}
      />
      <nav aria-label="Cadastros do estoque" className="flex flex-wrap gap-2 border-b border-border pb-2">
        <Button variant={tabBins ? 'secondary' : 'ghost'} className="min-h-11" aria-pressed={tabBins} onClick={() => mudaAba('bins')}>BINS</Button>
        <Button variant={!tabBins ? 'secondary' : 'ghost'} className="min-h-11" aria-pressed={!tabBins} onClick={() => mudaAba('locais')}>Locais de estoque</Button>
      </nav>

      {locais.isError && <p role="alert">Não foi possível carregar os locais. <button type="button" className="underline" onClick={() => void locais.refetch()}>Tentar novamente</button></p>}
      {edicao && <Card>
        <CardHeader><CardTitle>{edicao.item ? 'Editar' : 'Cadastrar'} {edicao.tipo === 'bin' ? 'BIN' : 'local'}</CardTitle></CardHeader>
        <CardContent>
          <form key={edicao.tipo + ':' + (edicao.item?.id ?? 'novo')}
            onSubmit={(event) => { event.preventDefault(); if (!salvar.isPending) salvar.mutate(event.currentTarget); }}
            className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="estoque-nome">Nome</Label><Input id="estoque-nome" name="nome" required maxLength={edicao.tipo === 'bin' ? 120 : 100} defaultValue={edicao.item?.nome} /></div>
            {edicao.tipo === 'bin' ? <>
              <div className="space-y-2"><Label htmlFor="estoque-local">Local</Label><select className={selectClass} required id="estoque-local" name="local_id" defaultValue={edicao.item?.local_id ?? ''}>
                <option value="" disabled>Selecione um local</option>{itensLocais.filter((item) => item.ativo || item.id === edicao.item?.local_id).map((item) => <option key={item.id} value={item.id}>{caminho(item.id, mapa)}</option>)}
              </select></div>
              <div className="space-y-2"><Label htmlFor="estoque-codigo">Código</Label><Input id="estoque-codigo" name="codigo" required maxLength={100} defaultValue={edicao.item?.codigo} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-etiqueta">Identificador da etiqueta existente</Label><Input id="estoque-etiqueta" name="etiqueta" maxLength={200} defaultValue={edicao.item?.etiqueta ?? ''} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-ordem">Ordem de coleta</Label><Input id="estoque-ordem" name="ordem_coleta" type="number" min="0" step="1" required defaultValue={edicao.item?.ordem_coleta ?? 0} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-capacidade">Capacidade</Label><Input id="estoque-capacidade" name="capacidade" type="number" min="0" step="0.001" defaultValue={edicao.item?.capacidade ?? ''} /></div>
            </> : <>
              <div className="space-y-2"><Label htmlFor="estoque-tipo">Tipo</Label><Input id="estoque-tipo" name="tipo" required maxLength={50} defaultValue={edicao.item?.tipo} /></div>
              <div className="space-y-2"><Label htmlFor="estoque-pai">Local superior</Label><select className={selectClass} id="estoque-pai" name="parent_id" defaultValue={edicao.item?.parent_id ?? ''}>
                <option value="">Raiz do estoque</option>{itensLocais.filter((item) => item.id !== edicao.item?.id).map((item) => <option key={item.id} value={item.id}>{caminho(item.id, mapa)}</option>)}
              </select></div>
            </>}
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name="ativo" defaultChecked={edicao.item?.ativo ?? true} className="size-4 accent-primary" /> Ativo
            </label>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <Button type="submit" disabled={salvar.isPending}>{salvar.isPending ? 'Salvando…' : 'Salvar'}</Button>
              <Button type="button" variant="outline" disabled={salvar.isPending} onClick={() => setEdicao(null)}>Cancelar</Button>
              {salvar.isError && <span role="alert" className="text-sm text-destructive">{salvar.error.message}</span>}
            </div>
          </form>
        </CardContent>
      </Card>}

      {tabBins ? <section className="space-y-3" aria-label="Listagem de BINS">
        <form onSubmit={buscar} className="grid gap-3 rounded-lg border bg-card p-4 shadow-card md:grid-cols-2">
          <div className="flex min-w-0 items-end gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor="filtro-bin">Código, nome ou etiqueta</Label>
              <Input id="filtro-bin" value={busca} onChange={(e) => setBusca(e.target.value)} className="min-h-11" />
            </div>
            <Button type="submit" variant="outline" className="min-h-11">Buscar</Button>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-2">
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
                <option value="true">Ativos</option>
                <option value="false">Inativos</option>
              </select>
            </div>
          </div>
        </form>
        {bins.isPending && <p role="status">Carregando BINS…</p>}
        {bins.isError && <p role="alert">Não foi possível carregar os BINS. <button type="button" className="underline" onClick={() => void bins.refetch()}>Tentar novamente</button></p>}
        {bins.data && <>
          <nav aria-label="Paginação dos BINS" className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span role="status">{bins.data.total ? `${(bins.data.page - 1) * bins.data.pageSize + 1}–${Math.min(bins.data.page * bins.data.pageSize, bins.data.total)} de ${bins.data.total}` : '0 BINS'}</span>
            <div className="flex items-center gap-2">
              <Button size="icon" variant="outline" aria-label="Página anterior" disabled={page === 1 || bins.isFetching} onClick={() => setPage(page - 1)}><ChevronLeft className="size-4" /></Button>
              <span>{page} de {paginas}</span>
              <Button size="icon" variant="outline" aria-label="Próxima página" disabled={page >= paginas || bins.isFetching} onClick={() => setPage(page + 1)}><ChevronRight className="size-4" /></Button>
            </div>
          </nav>
          {bins.data.bins.length ? <ul className="divide-y rounded-lg border border-border bg-card shadow-card">
            {bins.data.bins.map((bin) => <li key={bin.id} className="flex flex-wrap items-center gap-3 p-3 hover:bg-muted/40">
              <div className="min-w-0 flex-1 basis-44">
                <p className="break-words text-sm font-semibold"><span className="font-mono">{bin.codigo}</span> · {bin.nome}</p>
                <p className="break-words text-xs text-muted-foreground">{caminho(bin.local_id, mapa)} · Ordem {bin.ordem_coleta}</p>
                {bin.etiqueta && <p className="break-all font-mono text-xs text-muted-foreground">{bin.etiqueta}</p>}
              </div>
              <div className="flex items-center gap-1"><Badge variant={bin.ativo ? 'success' : 'neutral'}>{bin.ativo ? 'Ativo' : 'Inativo'}</Badge>
                <Button size="icon" variant="ghost" aria-label={'Imprimir etiqueta ' + bin.codigo} onClick={() => void imprimir(bin, caminho(bin.local_id, mapa))}><Printer className="size-4" /></Button>
                {podeEditar && <Button size="icon" variant="ghost" aria-label={'Editar BIN ' + bin.codigo} onClick={() => abreEdicao({ tipo: 'bin', item: bin })}><Pencil className="size-4" /></Button>}
              </div>
            </li>)}
          </ul> : <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">{buscaAplicada || ativo !== 'todos' || local ? 'Nenhum BIN corresponde aos filtros.' : 'Ainda não há BINS cadastrados.'}</p>}
        </>}
      </section> : <section aria-label="Locais de estoque">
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
