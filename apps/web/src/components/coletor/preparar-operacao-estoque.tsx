import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, MapPin, Package, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import {
  rotaOperacoesEstoque, tiposOperacaoEstoque, type IdentificacaoEstoque,
  type NovaOperacaoEstoque, type OperacaoEstoque, type TipoOperacaoEstoque,
} from './operacao-estoque';
import { iniciarAudioLeitura } from './som-leitura';

type SeletorEstoqueProps = {
  empresaId: string;
  tipo: 'produto' | 'localizacao';
  rotulo: string;
  valor: IdentificacaoEstoque | null;
  selecionar: (valor: IdentificacaoEstoque | null) => void;
  excluirId?: string;
  ocupado: boolean;
};

function SeletorEstoque({ empresaId, tipo, rotulo, valor, selecionar, excluirId, ocupado }: SeletorEstoqueProps) {
  const id = useId();
  const campo = useRef<HTMLInputElement>(null);
  const selecionado = useRef<HTMLButtonElement>(null);
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  const texto = busca.trim();

  useEffect(() => {
    const timer = window.setTimeout(() => setTermo(texto), 350);
    return () => window.clearTimeout(timer);
  }, [texto]);

  const consulta = useQuery({
    queryKey: ['coletor-cadastro', empresaId, tipo, termo],
    enabled: !valor && texto === termo,
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ search: termo, pageSize: '10' });
      if (tipo === 'produto') {
        query.set('situacao', 'A');
        const { items, total } = await api<{ items: IdentificacaoEstoque[]; total: number }>('/api/produtos?' + query, { signal });
        return { itens: items, total };
      }
      query.set('ativo', 'true');
      const { bins, total } = await api<{ bins: IdentificacaoEstoque[]; total: number }>('/api/estoque/bins?' + query, { signal });
      return { itens: bins, total };
    },
  });

  if (valor) {
    return (
      <div className="space-y-1.5">
        <p className="text-sm font-medium">{rotulo}</p>
        <div className="flex min-h-14 items-center gap-2.5 rounded-md border bg-secondary/40 px-3 py-2">
          <Check className="size-4 shrink-0 text-success-fg" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-semibold">{valor.nome}</p>
            <p className="break-all font-mono text-xs text-muted-foreground">{valor.codigo}</p>
          </div>
          <Button ref={selecionado} type="button" size="sm" variant="ghost" className="shrink-0" disabled={ocupado}
            aria-label={`Alterar ${rotulo.toLowerCase()}`} onClick={() => {
              selecionar(null);
              requestAnimationFrame(() => campo.current?.focus());
            }}>Alterar</Button>
        </div>
      </div>
    );
  }

  const carregando = texto !== termo || consulta.isPending;
  const itens = carregando ? [] : (consulta.data?.itens ?? []).filter((item) => item.id !== excluirId);
  const escolher = (item: IdentificacaoEstoque) => {
    selecionar(item);
    requestAnimationFrame(() => selecionado.current?.focus());
  };

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{rotulo}</Label>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input ref={campo} id={id} value={busca} autoComplete="off" maxLength={150} disabled={ocupado}
          placeholder={tipo === 'produto' ? 'Buscar nome, SKU ou EAN' : 'Buscar nome ou código'} className="h-11 pl-9"
          onChange={({ target }) => setBusca(target.value)} onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (itens.length === 1) escolher(itens[0]!);
          }} />
      </div>
      {carregando ? <p role="status" className="text-xs text-muted-foreground">Buscando…</p> :
        consulta.isError ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-danger-fg" role="alert">
            Não foi possível carregar a busca.
            <Button type="button" variant="outline" size="sm" onClick={() => void consulta.refetch()}>Tentar novamente</Button>
          </div>
        ) : !itens.length ? <p role="status" className="text-xs text-muted-foreground">Nenhum resultado. Ajuste a busca.</p> : (
          <>
            <ul aria-label={`Resultados para ${rotulo.toLowerCase()}`} className="max-h-40 divide-y overflow-y-auto rounded-md border">
              {itens.map((item) => (
                <li key={item.id}>
                  <button type="button" disabled={ocupado} onClick={() => escolher(item)}
                    className="flex min-h-11 w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus">
                    {tipo === 'produto' ? <Package className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> :
                      <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                    <span className="min-w-0 flex-1 break-words text-sm">{item.nome}</span>
                    <span className="max-w-[44%] break-all text-right font-mono text-xs text-muted-foreground">{item.codigo}</span>
                  </button>
                </li>
              ))}
            </ul>
            {(consulta.data?.total ?? 0) > 10 && <p className="text-xs text-muted-foreground">Refine a busca para localizar um resultado fora desta lista.</p>}
          </>
        )}
    </div>
  );
}

export function PrepararOperacaoEstoque({ tipo, empresaId, produtoId, voltar, abrir }: {
  tipo: TipoOperacaoEstoque;
  empresaId: string;
  produtoId?: string;
  voltar: () => void;
  abrir: (id: string) => void;
}) {
  const definicao = tiposOperacaoEstoque[tipo];
  const [escolhido, setProduto] = useState<IdentificacaoEstoque | null>();
  const inicial = useQuery({
    queryKey: ['coletor-cadastro', empresaId, 'produto-inicial', produtoId],
    enabled: Boolean(produtoId) && escolhido === undefined,
    retry: false,
    queryFn: ({ signal }) => api<IdentificacaoEstoque & { situacao: string; excluido_bling_em: string | null }>(`/api/produtos/${produtoId}`, { signal }),
  });
  const produto = escolhido === undefined
    ? inicial.data?.situacao === 'A' && !inicial.data.excluido_bling_em ? inicial.data : null
    : escolhido;
  const [origem, setOrigem] = useState<IdentificacaoEstoque | null>(null);
  const [destino, setDestino] = useState<IdentificacaoEstoque | null>(null);
  const tentativa = useRef<{ dados: string; id: string } | null>(null);
  const enviando = useRef(false);
  const queryClient = useQueryClient();
  const criar = useMutation({
    mutationFn: (body: NovaOperacaoEstoque) => api<{ operacao: OperacaoEstoque }>(rotaOperacoesEstoque, { method: 'POST', body }),
    onSuccess: ({ operacao }) => {
      queryClient.setQueryData(['coletor-estoque', empresaId, operacao.id], { operacao });
      void queryClient.invalidateQueries({ queryKey: ['coletor-estoque', empresaId, 'lista'] });
      abrir(operacao.id);
    },
    onSettled: () => { enviando.current = false; },
  });

  const pronta = Boolean(produto && destino && (!definicao.usaOrigem || origem && origem.id !== destino.id));
  const rotuloDestino = tipo === 'inventario' ? 'Posição a contar' : tipo === 'recebimento' ? 'Posição de recebimento' : 'Posição de destino';

  function iniciar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pronta || !produto || !destino || enviando.current) return;
    iniciarAudioLeitura();
    const documento = String(new FormData(event.currentTarget).get('documento') ?? '').trim();
    const dados = { tipo, produtoId: produto.id, origemId: origem?.id, destinoId: destino.id, documento: documento || undefined };
    const chave = JSON.stringify(dados);
    if (tentativa.current?.dados !== chave) tentativa.current = { dados: chave, id: crypto.randomUUID() };
    enviando.current = true;
    criar.mutate({ ...dados, id: tentativa.current.id });
  }

  return (
    <Card className="max-w-3xl space-y-4 p-4 sm:p-5">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold">{definicao.rotulo}</h2>
        <p className="text-sm text-muted-foreground">{definicao.descricao} Em seguida, faça as leituras no coletor.</p>
      </header>
      <form onSubmit={iniciar} className="space-y-4">
        {produtoId && escolhido === undefined && inicial.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">Carregando produto…</p>
        ) : (
          <SeletorEstoque empresaId={empresaId} tipo="produto" rotulo="Produto" valor={produto} selecionar={setProduto} ocupado={criar.isPending} />
        )}
        {produto && definicao.usaOrigem &&
          <SeletorEstoque empresaId={empresaId} tipo="localizacao" rotulo="Posição de origem" valor={origem} selecionar={setOrigem}
            excluirId={destino?.id} ocupado={criar.isPending} />}
        {produto && (!definicao.usaOrigem || origem) &&
          <SeletorEstoque empresaId={empresaId} tipo="localizacao" rotulo={rotuloDestino} valor={destino} selecionar={setDestino}
            excluirId={origem?.id} ocupado={criar.isPending} />}
        {destino && <div className="space-y-1.5">
          <Label htmlFor="documento-operacao">Documento de referência <span className="font-normal text-muted-foreground">(opcional)</span></Label>
          <Input id="documento-operacao" name="documento" type="text" className="h-11" maxLength={120} placeholder="NF ou ordem de serviço" disabled={criar.isPending} />
        </div>}
        {criar.error && <p role="alert" className="rounded-md bg-danger-bg p-3 text-sm text-danger-fg">{criar.error.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={voltar} disabled={criar.isPending}>Voltar</Button>
          <Button type="submit" disabled={!pronta || criar.isPending}>
            {criar.isPending ? 'Preparando…' : 'Começar leituras'} <ArrowRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </form>
    </Card>
  );
}
