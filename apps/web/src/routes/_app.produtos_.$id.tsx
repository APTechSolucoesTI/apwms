import { createFileRoute, Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Package,
  Boxes,
  Link2,
  RefreshCw,
  Stethoscope,
  Loader2,
  MapPin,
  AlertTriangle,
  ExternalLink,
  History,
  CheckCircle2,
  CircleAlert,
  Save,
  Printer,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { meQuery } from '@/lib/auth';
import { PainelLocalizacoes } from '@/components/produtos/painel-localizacoes';
import { EstudioEtiquetas } from '@/components/etiquetas/estudio-etiquetas';

export const Route = createFileRoute('/_app/produtos_/$id')({
  component: ProdutoDetalhePage,
});

type Aba = 'geral' | 'estoque' | 'anuncios' | 'integracao';
type ProdutoRelacionado = { id: string; codigo: string; nome: string; nome_variacao_bling: string | null };
type Movimento = {
  id: string; tipo: string; quantidade: number | string; criado_em: string; operador: string | null;
  localizacao_origem: string | null; localizacao_destino: string | null; documento: string | null;
  observacao: string | null; origem_id: string | null;
};

const nomesMovimentos: Record<string, string> = {
  entrada: 'Entrada', saida: 'Saída', ajuste: 'Ajuste', transferencia: 'Transferência',
  recebimento: 'Recebimento', armazenagem: 'Armazenagem', movimentacao: 'Movimentação', inventario: 'Inventário',
  reserva: 'Reserva', liberacao: 'Liberação de reserva',
};
const formatarMovimento = new Intl.NumberFormat('pt-BR', { signDisplay: 'exceptZero', maximumFractionDigits: 3 }).format;

const ABAS: { chave: Aba; titulo: string; icone: typeof Package }[] = [
  { chave: 'geral', titulo: 'Geral', icone: Package },
  { chave: 'estoque', titulo: 'Estoque e localização', icone: MapPin },
  { chave: 'anuncios', titulo: 'Anúncios', icone: Link2 },
  { chave: 'integracao', titulo: 'Integração', icone: RefreshCw },
];

function ProdutoDetalhePage() {
  const { id } = useParams({ from: '/_app/produtos_/$id' });
  const queryClient = useQueryClient();
  const [aba, setAba] = useState<Aba>('geral');
  const [imprimir, setImprimir] = useState(false);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [diagnostico, setDiagnostico] = useState<Record<string, unknown> | null>(null);
  const { data: usuario } = useQuery(meQuery);
  const podeEditarPosicao = usuario?.papel === 'admin';

  const { data: produto, isPending } = useQuery({
    queryKey: ['produto', id],
    queryFn: async () => api<any>(`/api/produtos/${id}`),
  });
  const variacoes: ProdutoRelacionado[] = produto?.variacoes ?? [];
  const produtoPai: ProdutoRelacionado | null = produto?.produto_pai ?? null;

  const { data: estrutura } = useQuery({
    queryKey: ['produto-estrutura', id],
    queryFn: async () => api<any>(`/api/produtos/${id}/estrutura`),
    enabled: !isPending,
  });

  const movimentos = useQuery({
    queryKey: ['produto-movimentos', id, usuario?.empresa_id],
    queryFn: ({ signal }) => api<{ movimentos: Movimento[] }>(`/api/produtos/${id}/movimentos`, { signal }),
    enabled: !isPending && aba === 'estoque',
  });

  const { data: anuncios } = useQuery({
    queryKey: ['produto-anuncios', id],
    queryFn: async () => api<any>(`/api/produtos/${id}/anuncios`),
    enabled: !isPending && aba === 'anuncios',
  });

  const { data: imagens } = useQuery({
    queryKey: ['produto-imagens', id],
    queryFn: async () => api<any>(`/api/produtos/${id}/imagens`),
    enabled: !isPending,
  });

  const sincronizarProduto = useMutation({
    mutationFn: async () => api(`/api/produtos/${id}/sincronizar`, { method: 'POST' }),
    onSuccess: () => {
      setMensagem('Sincronização deste produto enfileirada.');
      queryClient.invalidateQueries({ queryKey: ['produto', id] });
    },
    onError: (e: any) => setMensagem(e?.message ?? 'Erro ao sincronizar.'),
  });

  const diagnosticar = useMutation({
    mutationFn: async () =>
      api<Record<string, unknown>>('/api/integrations/bling/diagnostico', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (dados) => setDiagnostico(dados),
    onError: (e: any) => setDiagnostico({ erro: e?.message ?? 'Falha no diagnóstico.' }),
  });

  if (isPending) return <div className="py-20 text-center">Carregando…</div>;
  if (!produto) return <div className="py-20 text-center">Produto não encontrado.</div>;

  const fisico = Number(produto.saldo_fisico ?? 0);
  const disponivel = Number(produto.saldo_virtual ?? 0);
  const reservado = Math.max(fisico - disponivel, 0);
  const listaImagens = imagens?.imagens ?? [];
  const semLocalizacao = !produto.localizacao_wms;

  return (
    <div className="space-y-5">
      {imprimir && <EstudioEtiquetas tipo="produto" itens={[{ id, codigo: produto.codigo, descricao: produto.nome }]} fechar={() => setImprimir(false)} />}
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <Link to="/produtos">
            <Button variant="outline" size="icon" aria-label="Voltar">
              <ArrowLeft className="size-5" aria-hidden="true" />
            </Button>
          </Link>
          {listaImagens[0]?.url ? (
            <img
              src={listaImagens[0].url}
              alt=""
              className="size-16 rounded-lg border border-border bg-white object-contain"
            />
          ) : produto.imagem_url ? (
            <img
              src={produto.imagem_url}
              alt=""
              className="size-16 rounded-lg border border-border bg-white object-contain"
            />
          ) : (
            <span className="flex size-16 items-center justify-center rounded-lg border border-dashed border-border">
              <Package className="size-6 text-muted-foreground" aria-hidden="true" />
            </span>
          )}
          <div>
            <h1 className="text-xl font-semibold leading-tight">{produto.nome.trim()}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-muted-foreground">{produto.codigo}</span>
              <Badge variant={produto.situacao === 'A' ? 'success' : 'neutral'}>
                {produto.excluido_bling_em ? 'Excluído no Bling' : produto.situacao === 'A' ? 'Ativo' : 'Inativo'}
              </Badge>
              <Badge variant="outline">
                {produto.formato === 'E' ? 'Kit' : produto.formato === 'V' ? 'Variação' : 'Simples'}
              </Badge>
              {semLocalizacao && (
                <Badge variant="warning">
                  <AlertTriangle className="mr-1 size-3.5" aria-hidden="true" />
                  Sem localização
                </Badge>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {produto.situacao === 'A' && !produto.excluido_bling_em && <Button type="button" variant="outline" size="sm" onClick={() => setImprimir(true)}>
            <Printer className="size-4" aria-hidden="true" /> Etiqueta
          </Button>}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setDiagnostico(null);
              diagnosticar.mutate();
            }}
            disabled={diagnosticar.isPending}
          >
            {diagnosticar.isPending ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Stethoscope className="mr-1.5 size-4" aria-hidden="true" />
            )}
            Diagnosticar
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => sincronizarProduto.mutate()}
            disabled={sincronizarProduto.isPending}
          >
            <RefreshCw
              className={`mr-1.5 size-4 ${sincronizarProduto.isPending ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Sincronizar
          </Button>
        </div>
      </div>

      {mensagem && (
        <p className="rounded-md bg-muted px-3 py-1.5 text-sm text-muted-foreground">{mensagem}</p>
      )}

      {/* Abas */}
      <div className="flex gap-1 overflow-x-auto border-b border-border">
        {ABAS.map((item) => {
          const Icon = item.icone;
          const ativa = aba === item.chave;
          return (
            <button
              key={item.chave}
              type="button"
              onClick={() => setAba(item.chave)}
              className={`flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                ativa
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon className="size-4" aria-hidden="true" />
              {item.titulo}
              {item.chave === 'anuncios' && (produto.mlb_ids?.length ?? 0) > 0 && (
                <Badge variant="neutral">{produto.mlb_ids.length}</Badge>
              )}
            </button>
          );
        })}
      </div>

      {/* ---------------- GERAL ---------------- */}
      {aba === 'geral' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <Card>
              <CardHeader>
                <CardTitle>Imagens</CardTitle>
                <CardDescription>
                  {listaImagens.length
                    ? `${listaImagens.length} imagem(ns) do produto`
                    : 'Nenhuma imagem importada do Bling'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {listaImagens.length ? (
                  <div className="flex flex-wrap gap-3">
                    {listaImagens.map((img: any) => (
                      <a
                        key={img.id}
                        href={img.url}
                        target="_blank"
                        rel="noreferrer"
                        className="group relative size-24 overflow-hidden rounded-lg border border-border bg-white"
                      >
                        <img
                          src={img.url_miniatura ?? img.url}
                          alt=""
                          loading="lazy"
                          className="size-full object-contain"
                        />
                        {img.principal && (
                          <span className="absolute left-1 top-1 rounded bg-primary px-1 text-[10px] font-medium text-primary-foreground">
                            Principal
                          </span>
                        )}
                      </a>
                    ))}
                  </div>
                ) : produto.imagem_url ? (
                  <img
                    src={produto.imagem_url}
                    alt=""
                    className="size-32 rounded-lg border border-border bg-white object-contain"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-10 text-center">
                    <Package className="size-8 text-muted-foreground" aria-hidden="true" />
                    <p className="text-xs text-muted-foreground">
                      O produto não tem imagem no Bling, ou a sincronização ainda não rodou.
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Informações gerais</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm md:grid-cols-3">
                  <div>
                    <dt className="text-xs text-muted-foreground">SKU / Código</dt>
                    <dd className="font-mono">{produto.codigo}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Código de barras</dt>
                    <dd className="font-mono">{produto.gtin || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Unidade</dt>
                    <dd>{produto.unidade || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Tipo</dt>
                    <dd>{produto.tipo}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Preço</dt>
                    <dd>
                      {produto.preco == null ? '—' : Number(produto.preco).toLocaleString('pt-BR', {
                        style: 'currency',
                        currency: 'BRL',
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">NCM</dt>
                    <dd>{produto.ncm || '—'}</dd>
                  </div>
                  <div className="col-span-2 md:col-span-3">
                    <dt className="text-xs text-muted-foreground">Descrição curta</dt>
                    <dd className="text-muted-foreground">
                      {produto.descricao_curta?.trim() || '—'}
                    </dd>
                  </div>
                </dl>
              </CardContent>
            </Card>

            {(produtoPai || variacoes.length > 0) && (
              <Card>
                <CardHeader><CardTitle>Variações do Bling</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {produtoPai && (
                    <p className="text-sm">
                      <span className="text-muted-foreground">Produto pai </span>
                      <Link to="/produtos/$id" params={{ id: produtoPai.id }} className="font-medium text-primary underline-offset-4 hover:underline">
                        {produtoPai.nome}
                      </Link>
                    </p>
                  )}
                  {variacoes.length > 0 && (
                    <ul className="divide-y rounded-md border">
                      {variacoes.map((variacao) => (
                        <li key={variacao.id}>
                          <Link to="/produtos/$id" params={{ id: variacao.id }} className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm hover:bg-muted">
                            <span className="min-w-0 break-words font-medium">{variacao.nome_variacao_bling || variacao.nome}</span>
                            <span className="font-mono text-xs text-muted-foreground">{variacao.codigo}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            )}

            {produto.formato === 'E' && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Boxes className="size-5" aria-hidden="true" />
                    Composição (kit)
                  </CardTitle>
                  <CardDescription>
                    Componentes que precisam ser conferidos item a item no coletor.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-border text-left text-xs text-muted-foreground">
                        <th className="pb-2">SKU</th>
                        <th className="pb-2">Nome</th>
                        <th className="pb-2 text-right">Qtd</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(estrutura?.componentes ?? []).map((c: any) => {
                        const p = estrutura?.produtos?.find(
                          (pp: any) => pp.id === c.componente_id,
                        );
                        return (
                          <tr key={c.componente_id} className="border-b border-border">
                            <td className="py-2 font-mono text-xs">{p?.codigo || '—'}</td>
                            <td className="py-2">{p?.nome || '—'}</td>
                            <td className="py-2 text-right">{c.quantidade}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="space-y-5">
            <Card>
              <CardHeader>
                <CardTitle>Saldos informados pelo Bling</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <dl className="space-y-2 text-sm">
                  <div className="flex items-center justify-between">
                    <dt className="text-xs text-muted-foreground">Físico</dt>
                    <dd className="font-semibold">{fisico}</dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-xs text-muted-foreground">Reservado</dt>
                    <dd className="font-semibold">{reservado}</dd>
                  </div>
                  <div className="flex items-center justify-between border-t border-border pt-2">
                    <dt className="text-xs text-muted-foreground">Disponível</dt>
                    <dd
                      className={`text-lg font-bold ${
                        disponivel > 0
                          ? 'text-success-fg'
                          : disponivel < 0
                            ? 'text-danger-fg'
                            : 'text-muted-foreground'
                      }`}
                    >
                      {disponivel}
                    </dd>
                  </div>
                </dl>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => setAba('estoque')}
                >
                  <MapPin className="mr-1.5 size-4" aria-hidden="true" />
                  Ver localizações e histórico
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Configuração de coleta</CardTitle>
              </CardHeader>
              <CardContent>
                <ConfiguracaoColeta produto={produto} />
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* ---------------- ESTOQUE ---------------- */}
      {aba === 'estoque' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <PainelLocalizacoes key={id} produtoId={id} empresaId={usuario?.empresa_id} edicao={podeEditarPosicao}
            podeContar={podeEditarPosicao || usuario?.papel === 'operador'} />

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <History className="size-5" aria-hidden="true" />
                Movimentações
              </CardTitle>
              <CardDescription>Entradas, saídas e ajustes deste produto.</CardDescription>
            </CardHeader>
            <CardContent>
              {movimentos.isPending ? <p role="status" className="text-sm text-muted-foreground">Carregando movimentações…</p>
                : movimentos.isError ? <div role="alert" className="space-y-2 text-sm text-danger-fg">
                  <p>Não foi possível carregar as movimentações.</p>
                  <Button variant="outline" size="sm" onClick={() => void movimentos.refetch()}>Tentar novamente</Button>
                </div> : movimentos.data.movimentos.length ? (
                <ul className="space-y-2">
                  {movimentos.data.movimentos.map((mov) => (
                    <li
                      key={mov.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-border p-3 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="font-medium">
                          {(mov.origem_id?.startsWith('coletor:') && mov.observacao && nomesMovimentos[mov.observacao]) || nomesMovimentos[mov.tipo] || mov.tipo}
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {[mov.localizacao_origem, mov.localizacao_destino].filter(Boolean).join(' → ') || '—'}
                          {mov.documento && ` · ${mov.documento}`}
                        </div>
                        {mov.operador && <p className="mt-0.5 text-xs text-muted-foreground">{mov.operador}</p>}
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-semibold tabular-nums">
                          {formatarMovimento(mov.tipo === 'saida' ? -Math.abs(Number(mov.quantidade)) : Number(mov.quantidade))}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {new Date(mov.criado_em).toLocaleString('pt-BR')}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-10 text-center">
                  <History className="size-8 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-medium">Sem movimentações</p>
                  <p className="text-xs text-muted-foreground">
                    Nenhuma entrada ou saída foi registrada para este produto.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ---------------- ANÚNCIOS ---------------- */}
      {aba === 'anuncios' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Link2 className="size-5" aria-hidden="true" />
              Anúncios no Mercado Livre
            </CardTitle>
            <CardDescription>
              Um produto pode estar em vários anúncios. Cada MLB é um anúncio diferente no
              Mercado Livre.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {anuncios?.anuncios?.length ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-muted-foreground">
                      <th className="pb-2">MLB</th>
                      <th className="pb-2">Título</th>
                      <th className="pb-2">SKU</th>
                      <th className="pb-2">Sincronizado em</th>
                      <th className="pb-2 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {anuncios.anuncios.map((an: any) => (
                      <tr key={an.id} className="border-b border-border">
                        <td className="py-2 font-mono text-xs">{an.mlb_id}</td>
                        <td className="py-2">
                          {an.titulo ?? <span className="text-muted-foreground">—</span>}
                        </td>
                        <td className="py-2 font-mono text-xs">{an.sku}</td>
                        <td className="py-2 text-xs text-muted-foreground">
                          {an.atualizado_em
                            ? new Date(an.atualizado_em).toLocaleString('pt-BR')
                            : '—'}
                        </td>
                        <td className="py-2 text-right">
                          <a
                            href={`https://mercadolivre.com.br/item/${an.mlb_id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs underline underline-offset-4"
                          >
                            Abrir
                            <ExternalLink className="size-3" aria-hidden="true" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-12 text-center">
                <Link2 className="size-8 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium">Nenhum anúncio vinculado</p>
                <p className="text-xs text-muted-foreground">
                  O vínculo MLB↔SKU é montado na sincronização, a partir dos anúncios da integração
                  Mercado Livre no Bling.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ---------------- INTEGRAÇÃO ---------------- */}
      {aba === 'integracao' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Dados do Bling</CardTitle>
              <CardDescription>Identificadores e estado da integração deste produto.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-xs text-muted-foreground">ID no Bling</dt>
                  <dd className="font-mono text-xs">{produto.id_bling ?? '—'}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-xs text-muted-foreground">ID da categoria</dt>
                  <dd className="font-mono text-xs">{produto.categoria_id ?? '—'}</dd>
                </div>
                <div className="flex items-start justify-between gap-3">
                  <dt className="text-xs text-muted-foreground">Localização inicial no Bling</dt>
                  <dd className="min-w-0 break-words text-right font-mono text-xs">
                    {produto.localizacao_bling ?? '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-xs text-muted-foreground">Última sincronização</dt>
                  <dd className="text-xs">
                    {new Date(produto.atualizado_em).toLocaleString('pt-BR')}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-xs text-muted-foreground">Situação da integração</dt>
                  <dd>
                    {produto.situacao === 'A' ? (
                      <Badge variant="success">
                        <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                        Sincronizado
                      </Badge>
                    ) : (
                      <Badge variant="danger">
                        <CircleAlert className="mr-1 size-3.5" aria-hidden="true" />
                        Divergente
                      </Badge>
                    )}
                  </dd>
                </div>
                {produto.integracao_id === null && (
                  <div className="rounded-md bg-warning-bg p-3 text-xs text-warning-fg">
                    Este produto não está vinculado a uma conexão Bling. A sincronização pode não
                    atualizá-lo.
                  </div>
                )}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                Diagnóstico da API
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDiagnostico(null);
                    diagnosticar.mutate();
                  }}
                  disabled={diagnosticar.isPending}
                >
                  {diagnosticar.isPending ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Stethoscope className="mr-1.5 size-4" aria-hidden="true" />
                  )}
                  Executar
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {diagnostico ? (
                <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 text-[11px] leading-relaxed">
                  {JSON.stringify(diagnostico, null, 2)}
                </pre>
              ) : (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  Execute o diagnóstico para ver o estado da API do Bling.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

/** Formulário de configuração de coleta (modo de separação). */
function ConfiguracaoColeta({ produto }: { produto: any }) {
  const queryClient = useQueryClient();
  const [modo, setModo] = useState<string>(produto.modo_separacao ?? 'unidade');
  const [orientacao, setOrientacao] = useState<string>(produto.orientacao_medida ?? '');
  const [mensagem, setMensagem] = useState<string | null>(null);

  const salvar = useMutation({
    mutationFn: async () =>
      api(`/api/produtos/${produto.id}`, {
        method: 'PATCH',
        body: {
          modo_separacao: modo,
          orientacao_medida: modo === 'medida' ? orientacao : null,
        },
      }),
    onSuccess: () => {
      setMensagem('Salvo.');
      queryClient.invalidateQueries({ queryKey: ['produto', produto.id] });
    },
    onError: (error: any) => setMensagem(error?.message ?? 'Erro ao salvar.'),
  });

  const MODOS = [
    { value: 'unidade', label: 'Unidade', descricao: 'Retire o item da localização e confirme a quantidade.' },
    { value: 'kit', label: 'Kit (composição)', descricao: 'Apita a caixa do kit e confere cada componente.' },
    { value: 'medida', label: 'Por medida', descricao: 'Informa a metragem necessária e o motivo.' },
  ];

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Modo de separação</legend>
        <div className="grid gap-2">
          {MODOS.map((opcao) => {
            const ativo = modo === opcao.value;
            return (
              <button
                key={opcao.value}
                type="button"
                onClick={() => setModo(opcao.value)}
                className={`rounded-lg border p-3 text-left transition-colors ${
                  ativo ? 'border-primary bg-accent' : 'border-border hover:bg-muted/60'
                }`}
              >
                <span className="block text-sm font-medium">{opcao.label}</span>
                <span className="block text-xs text-muted-foreground">{opcao.descricao}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {modo === 'medida' && (
        <div className="space-y-1.5">
          <Label htmlFor="orientacao">Orientação para o coletor</Label>
          <Input
            id="orientacao"
            value={orientacao}
            onChange={(e) => setOrientacao(e.target.value)}
            placeholder="Ex.: corte a peça conforme o pedido do cliente"
          />
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => salvar.mutate()} disabled={salvar.isPending}>
          <Save className="mr-1.5 size-4" aria-hidden="true" />
          Salvar
        </Button>
        {mensagem && <span className="text-xs text-muted-foreground">{mensagem}</span>}
      </div>
    </div>
  );
}
