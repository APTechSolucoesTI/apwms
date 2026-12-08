import { useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, CheckCircle2, MapPin, Plus, ScanLine, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmacaoColetor } from '@/components/coletor/confirmacao-coletor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { corpoVinculoLocalizacao } from './localizacoes';

type LocalizacaoProduto = {
  id: string;
  bin_id: string | null;
  bin_codigo: string | null;
  bin_etiqueta?: string | null;
  bin_ordem_coleta?: number | null;
  localizacao: string;
  deposito_nome: string | null;
  origem: string;
  principal: boolean;
  quantidade: number | string;
  quantidade_reservada: number | string;
  quantidade_validada: boolean;
  disponivel: number | null;
};

type Formulario = { tipo: 'adicionar' }
  | { tipo: 'trocar' | 'remover'; localizacao: LocalizacaoProduto };

type Comando = { tipo: 'vincular'; localizacaoId: string; posicaoId?: string }
  | { tipo: 'principal' | 'remover'; posicaoId: string };

const formatarQuantidade = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 }).format;

function identificador(localizacao: LocalizacaoProduto) {
  return localizacao.bin_etiqueta || localizacao.bin_codigo || localizacao.localizacao;
}

export function PainelLocalizacoes({ produtoId, empresaId, edicao, podeContar }: { produtoId: string; empresaId?: string; edicao: boolean; podeContar: boolean }) {
  const cache = useQueryClient();
  const endpoint = `/api/produtos/${produtoId}/localizacoes`;
  const [formulario, setFormulario] = useState<Formulario | null>(null);
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [localizacaoId, setLocalizacaoId] = useState('');
  const buscaId = useId();
  const selecaoId = useId();

  const posicoes = useQuery({
    queryKey: ['produto-localizacoes', produtoId, empresaId],
    queryFn: ({ signal }) => api<{ localizacoes: LocalizacaoProduto[] }>(endpoint, { signal }),
  });
  const mostraBusca = formulario?.tipo === 'adicionar' || formulario?.tipo === 'trocar';
  const locais = useQuery({
    queryKey: ['estoque-bins', 'vinculo-produto', empresaId, buscaAplicada],
    enabled: mostraBusca,
    queryFn: ({ signal }) => api<{ bins: { id: string; codigo: string; etiqueta: string | null }[]; total: number }>(
      '/api/estoque/bins?' + new URLSearchParams({ ativo: 'true', search: buscaAplicada, pageSize: '20' }), { signal },
    ),
  });

  const salvar = useMutation({
    mutationFn: (comando: Comando) => {
      if (comando.tipo === 'remover') return api(`${endpoint}/${comando.posicaoId}`, { method: 'DELETE' });
      const body = comando.tipo === 'vincular' ? corpoVinculoLocalizacao(comando.localizacaoId, comando.posicaoId)
        : { posicaoId: comando.posicaoId, principal: true };
      return api(endpoint, { method: 'POST', body });
    },
    onSuccess: async (_, comando) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['produto-localizacoes', produtoId] }),
        cache.invalidateQueries({ queryKey: ['produto-movimentos', produtoId] }),
        cache.invalidateQueries({ queryKey: ['produto', produtoId] }),
        cache.invalidateQueries({ queryKey: ['produtos'] }),
        cache.invalidateQueries({ queryKey: ['estoque-bins'] }),
        cache.invalidateQueries({ queryKey: ['estoque-produtos-localizacao'] }),
        cache.invalidateQueries({ queryKey: ['estoque-produtos-sem-localizacao'] }),
      ]);
      setFormulario(null);
      toast.success(comando.tipo === 'remover' ? 'Vínculo removido.' : 'Localizações atualizadas.');
    },
  });

  function abrir(proximo: Formulario | null) {
    if (salvar.isPending) return;
    setBusca('');
    setBuscaAplicada('');
    setLocalizacaoId('');
    salvar.reset();
    setFormulario(proximo);
  }

  const localizacoes = posicoes.data?.localizacoes ?? [];
  const idsVinculados = new Set(localizacoes.map((local) => local.bin_id));
  const opcoes = locais.data?.bins.filter((local) => !idsVinculados.has(local.id)) ?? [];

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="flex items-center gap-2"><MapPin className="size-5" aria-hidden="true" /> Localizações do produto</CardTitle>
          <div className="flex flex-wrap gap-1">
            <Button asChild variant="ghost" size="sm"><Link to="/estoque">Gerenciar localizações</Link></Button>
            {podeContar && <Button asChild variant="outline" size="sm"><Link to="/coletor" search={{ area: 'estoque', produtoId }}><ScanLine className="size-4" aria-hidden="true" /> Contar no coletor</Link></Button>}
          </div>
        </div>
        <CardDescription>Consulte os saldos por localização. Para contagens e movimentações, use o coletor.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {edicao && !formulario && <Button type="button" variant="outline" size="sm" onClick={() => abrir({ tipo: 'adicionar' })}><Plus className="size-4" aria-hidden="true" /> Vincular localização</Button>}
        {mostraBusca && (
          <form className="space-y-3 rounded-lg border border-border p-3" onSubmit={(event) => {
            event.preventDefault();
            if (localizacaoId && !salvar.isPending) salvar.mutate({ tipo: 'vincular', localizacaoId, posicaoId: formulario?.tipo === 'trocar' ? formulario.localizacao.id : undefined });
          }}>
            <h3 className="text-sm font-semibold">{formulario?.tipo === 'trocar' ? `Vincular a outra localização · ${identificador(formulario.localizacao)}` : 'Selecionar uma localização'}</h3>
            <div className="space-y-1.5">
              <Label htmlFor={buscaId}>Buscar pelo identificador da etiqueta</Label>
              <div className="flex gap-2">
                <Input id={buscaId} value={busca} maxLength={150} onChange={(event) => setBusca(event.target.value)} onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); setLocalizacaoId(''); setBuscaAplicada(busca.trim()); }
                }} />
                <Button type="button" variant="outline" onClick={() => { setLocalizacaoId(''); setBuscaAplicada(busca.trim()); }}>Buscar</Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={selecaoId}>Localização</Label>
              <select id={selecaoId} value={localizacaoId} onChange={(event) => setLocalizacaoId(event.target.value)} required disabled={locais.isPending || salvar.isPending}
                className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring">
                <option value="">{locais.isPending ? 'Carregando…' : 'Selecione uma localização'}</option>
                {opcoes.map((local) => <option key={local.id} value={local.id}>{local.etiqueta || local.codigo}</option>)}
              </select>
              {locais.isError && <p role="alert" className="text-sm text-danger-fg">Não foi possível carregar as localizações. <button type="button" className="underline" onClick={() => void locais.refetch()}>Tentar novamente</button></p>}
              {locais.data && !opcoes.length && <p className="text-xs text-muted-foreground">Nenhuma localização disponível nesta busca.</p>}
              {locais.data && locais.data.total > locais.data.bins.length && <p className="text-xs text-muted-foreground">Use a busca para encontrar outras localizações.</p>}
            </div>
            <div className="flex flex-wrap gap-2"><Button type="submit" size="sm" disabled={!localizacaoId || salvar.isPending}>{salvar.isPending ? 'Salvando…' : 'Salvar vínculo'}</Button><Button type="button" variant="ghost" size="sm" disabled={salvar.isPending} onClick={() => abrir(null)}>Cancelar</Button></div>
          </form>
        )}
        {posicoes.isPending && <div role="status" aria-label="Carregando localizações" className="space-y-2"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>}
        {posicoes.isError && <p role="alert" className="text-sm text-danger-fg">Não foi possível carregar as localizações do produto. <button type="button" className="underline" onClick={() => void posicoes.refetch()}>Tentar novamente</button></p>}
        {posicoes.isSuccess && !localizacoes.length && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Este produto ainda não possui uma localização vinculada.</p>}
        {localizacoes.length > 0 && <ul className="space-y-2" aria-label="Localizações vinculadas">
          {localizacoes.map((localizacao) => {
            const tag = identificador(localizacao);
            const temEstoque = Number(localizacao.quantidade) !== 0 || Number(localizacao.quantidade_reservada) !== 0;
            return (
              <li key={localizacao.id} className="space-y-3 rounded-lg border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-all font-mono text-sm font-semibold">{tag}</span>
                      {localizacao.principal && <Badge variant="success">Principal</Badge>}
                      <Badge variant={localizacao.origem === 'bling' ? 'outline' : 'info'}>{localizacao.origem === 'bling' ? 'Do Bling' : 'Do WMS'}</Badge>
                    </div>
                    {localizacao.bin_ordem_coleta != null && <p className="text-xs text-muted-foreground">Ordem de coleta {localizacao.bin_ordem_coleta}</p>}
                    {localizacao.deposito_nome && <p className="text-xs text-muted-foreground">{localizacao.deposito_nome}</p>}
                  </div>
                  {edicao && <div className="flex flex-wrap items-center gap-1">
                    {!localizacao.principal && <Button type="button" variant="ghost" size="icon" aria-label={`Definir ${tag} como principal`} title="Definir como principal" disabled={salvar.isPending} onClick={() => { abrir(null); salvar.mutate({ tipo: 'principal', posicaoId: localizacao.id }); }}><CheckCircle2 className="size-4" aria-hidden="true" /></Button>}
                    {(!localizacao.bin_id || !temEstoque) && <Button type="button" variant="ghost" size="icon" aria-label={`Trocar localização ${tag}`} title="Trocar localização" disabled={salvar.isPending} onClick={() => abrir({ tipo: 'trocar', localizacao })}><ArrowLeftRight className="size-4" aria-hidden="true" /></Button>}
                    {!temEstoque && <Button type="button" variant="ghost" size="icon" className="text-danger-fg" aria-label={`Remover vínculo com ${tag}`} title="Remover vínculo" disabled={salvar.isPending} onClick={() => abrir({ tipo: 'remover', localizacao })}><Trash2 className="size-4" aria-hidden="true" /></Button>}
                  </div>}
                </div>
                {localizacao.quantidade_validada ? (
                  <dl className="grid grid-cols-3 gap-2 text-xs">
                    <div><dt className="text-muted-foreground">Físico</dt><dd className="font-semibold tabular-nums">{formatarQuantidade(Number(localizacao.quantidade))}</dd></div>
                    <div><dt className="text-muted-foreground">Reservado</dt><dd className="font-semibold tabular-nums">{formatarQuantidade(Number(localizacao.quantidade_reservada))}</dd></div>
                    <div><dt className="text-muted-foreground">Disponível</dt><dd className="font-semibold tabular-nums">{formatarQuantidade(Number(localizacao.disponivel))}</dd></div>
                  </dl>
                ) : <p className="text-xs text-muted-foreground">Saldo físico a conferir.</p>}

              </li>
            );
          })}
        </ul>}
        {salvar.error && formulario?.tipo !== 'remover' && <p role="alert" className="rounded-md bg-danger-bg p-3 text-sm text-danger-fg">{salvar.error.message}</p>}
        {formulario?.tipo === 'remover' && <ConfirmacaoColetor titulo="Remover vínculo com a localização?"
          descricao={`O produto deixará de ser listado em ${identificador(formulario.localizacao)}.`}
          acao={salvar.isPending ? 'Removendo…' : 'Remover vínculo'} alerta cancelar={() => abrir(null)}
          confirmar={() => { if (!salvar.isPending) salvar.mutate({ tipo: 'remover', posicaoId: formulario.localizacao.id }); }}>
          {salvar.error && <p role="alert" className="text-sm text-danger-fg">{salvar.error.message}</p>}
        </ConfirmacaoColetor>}
      </CardContent>
    </Card>
  );
}
