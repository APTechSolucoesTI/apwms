import { createFileRoute, Link } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw,
  Plug,
  CheckCircle2,
  CircleAlert,
  Loader2,
  Plus,
  Building2,
  Package,
  Boxes,
  Link2,
  ChevronRight,
  Webhook,
  ShoppingCart,
  Stethoscope,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/settings/integracao')({
  component: IntegracaoPage,
});

type SyncInfo = {
  id: string;
  status: string;
  total_encontrado: number;
  total_sincronizado: number;
  total_erro: number;
  detalhes: Record<string, unknown>;
  erro: string | null;
  iniciado_em: string;
  finalizado_em: string | null;
};

type ConexaoBling = {
  id: string;
  nome: string;
  client_id: string;
  conectado: boolean;
  tem_credenciais: boolean;
  autorizacao_pendente: boolean;
  conectado_em: string | null;
  empresa_bling_id: string | null;
  empresa_bling_nome: string | null;
  ultima_sincronizacao: SyncInfo | null;
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
};

type BlingStatus = {
  conexoes: ConexaoBling[];
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
};

type ConexaoMl = {
  id: string;
  nome: string;
  client_id: string;
  user_id: string | null;
  conectado: boolean;
  conectado_em: string | null;
  escopos: string[] | null;
};

type MlStatus = {
  conexoes: ConexaoMl[];
  remessas: number;
  ultima_sincronizacao: SyncInfo | null;
};

function dataHora(valor: string | null | undefined): string {
  if (!valor) return '—';
  return new Date(valor).toLocaleString('pt-BR');
}

function IntegracaoPage() {
  const queryClient = useQueryClient();
  const [aba, setAba] = useState<'bling' | 'ml'>('bling');
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);

  // --- Bling ---
  const [nomeConexao, setNomeConexao] = useState('');
  const [blingClientId, setBlingClientId] = useState('');
  const [blingClientSecret, setBlingClientSecret] = useState('');

  const bling = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () => api<BlingStatus>('/api/integrations/bling'),
    refetchInterval: 15000,
  });

  const sincronizar = useMutation({
    mutationFn: async (integracaoId?: string) =>
      api('/api/integrations/bling/sync', {
        method: 'POST',
        body: integracaoId ? { integracaoId } : {},
      }),
    onSuccess: () => {
      setMensagem('Sincronização enfileirada. O status atualiza em alguns segundos.');
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao solicitar sincronização.'),
  });

  async function conectarBling(e: React.FormEvent) {
    e.preventDefault();
    setMensagem(null);
    try {
      const dados = await api<{ authorizeUrl: string }>('/api/integrations/bling/connect', {
        method: 'POST',
        body: {
          nome: nomeConexao.trim(),
          client_id: blingClientId,
          client_secret: blingClientSecret,
        },
      });
      window.location.replace(dados.authorizeUrl);
    } catch (erro: any) {
      setMensagem(erro?.message ?? 'Erro ao iniciar conexão com o Bling.');
    }
  }

  // --- Mercado Livre ---
  const [mlNome, setMlNome] = useState('Mercado Livre Nadel');
  const [mlClientId, setMlClientId] = useState('');
  const [mlClientSecret, setMlClientSecret] = useState('');

  const ml = useQuery({
    queryKey: ['integracao-ml'],
    queryFn: async () => api<MlStatus>('/api/integrations/ml'),
    refetchInterval: 15000,
  });

  const importarMl = useMutation({
    mutationFn: async () => api('/api/remessas-full/importar', { method: 'POST' }),
    onSuccess: () => {
      setMensagem('Importação de remessas enfileirada.');
      queryClient.invalidateQueries({ queryKey: ['integracao-ml'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao solicitar importação.'),
  });

  const diagnosticarMl = useMutation({
    mutationFn: async (integracaoId?: string) =>
      api<Record<string, unknown>>('/api/integrations/ml/diagnostico', {
        method: 'POST',
        body: integracaoId ? { integracaoId } : {},
      }),
    onSuccess: (dados) => setDiagnosticoMl(dados),
    onError: (erro: any) => setDiagnosticoMl({ erro: erro?.message ?? 'Falha no diagnóstico.' }),
  });
  const [diagnosticoMl, setDiagnosticoMl] = useState<Record<string, unknown> | null>(null);

  async function conectarMl(e: React.FormEvent) {
    e.preventDefault();
    setMensagem(null);
    try {
      const dados = await api<{ authorizeUrl: string }>('/api/integrations/ml/connect', {
        method: 'POST',
        body: { nome: mlNome.trim(), client_id: mlClientId, client_secret: mlClientSecret },
      });
      window.location.replace(dados.authorizeUrl);
    } catch (erro: any) {
      setMensagem(erro?.message ?? 'Erro ao iniciar conexão com o Mercado Livre.');
    }
  }

  // --- Webhooks (visão geral) ---
  const { data: webhooks } = useQuery({
    queryKey: ['webhooks'],
    queryFn: async () =>
      api<
        {
          id: string;
          provedor: string;
          url: string;
          ativo: boolean;
          integracao_id: string | null;
          nome_conexao: string | null;
        }[]
      >('/api/webhooks'),
  });

  const conexoesBling = bling.data?.conexoes ?? [];
  const conexoesMl = ml.data?.conexoes ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Integrações</h1>
          <p className="text-sm text-muted-foreground">
            Cada unidade tem sua própria conta, credencial e catálogo. As conexões são
            independentes: sincronizar uma não afeta a outra.
          </p>
        </div>
        {mensagem && (
          <p className="rounded-md bg-muted px-3 py-1.5 text-sm text-muted-foreground">{mensagem}</p>
        )}
      </div>

      {/* Abas */}
      <div className="flex gap-1 border-b border-border">
        <button
          type="button"
          onClick={() => setAba('bling')}
          className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            aba === 'bling'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          <Building2 className="size-4" aria-hidden="true" />
          Bling
          <Badge variant="neutral" className="ml-1">
            {conexoesBling.length}
          </Badge>
        </button>
        <button
          type="button"
          onClick={() => setAba('ml')}
          className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            aba === 'ml'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          <ShoppingCart className="size-4" aria-hidden="true" />
          Mercado Livre
          <Badge variant="neutral" className="ml-1">
            {conexoesMl.length}
          </Badge>
        </button>
      </div>

      {aba === 'bling' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Building2 className="size-5" aria-hidden="true" />
                      Contas Bling
                    </CardTitle>
                    <CardDescription>
                      Clique numa conexão para ver o catálogo, o webhook e o diagnóstico dela.
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    {conexoesBling.length > 1 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => sincronizar.mutate(undefined)}
                        disabled={sincronizar.isPending}
                      >
                        <RefreshCw
                          className={`mr-1.5 size-4 ${sincronizar.isPending ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        Sincronizar todas
                      </Button>
                    )}
                    <Button size="sm" onClick={() => setNovaAberta((v) => !v)}>
                      <Plus className="mr-1.5 size-4" aria-hidden="true" />
                      Nova conexão
                    </Button>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {conexoesBling.length > 0 ? (
                  <ul className="space-y-2">
                    {conexoesBling.map((conexao) => (
                      <li key={conexao.id}>
                        <Link
                          to="/settings/integracao/$id"
                          params={{ id: conexao.id }}
                          className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-accent/40"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold">{conexao.nome}</span>
                              {conexao.conectado ? (
                                <Badge variant="success">
                                  <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                                  Autorizado
                                </Badge>
                              ) : conexao.autorizacao_pendente ? (
                                <Badge variant="warning">
                                  <CircleAlert className="mr-1 size-3.5" aria-hidden="true" />
                                  Pendente
                                </Badge>
                              ) : (
                                <Badge variant="danger">
                                  <CircleAlert className="mr-1 size-3.5" aria-hidden="true" />
                                  Não conectado
                                </Badge>
                              )}
                            </div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              {conexao.empresa_bling_nome ?? 'Conta no Bling não identificada'}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1.5">
                              <Package className="size-4" aria-hidden="true" />
                              <span className="font-semibold text-foreground">
                                {conexao.catalogo.produtos}
                              </span>
                              produtos
                            </span>
                            <span className="flex items-center gap-1.5">
                              <Boxes className="size-4" aria-hidden="true" />
                              <span className="font-semibold text-foreground">
                                {conexao.catalogo.kits}
                              </span>
                              kits
                            </span>
                            <span className="flex items-center gap-1.5">
                              <Link2 className="size-4" aria-hidden="true" />
                              <span className="font-semibold text-foreground">
                                {conexao.catalogo.anuncios_mlb}
                              </span>
                              MLB
                            </span>
                          </div>

                          <ChevronRight
                            className="size-5 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="rounded-lg border border-dashed border-border p-8 text-center">
                    <Building2 className="mx-auto size-10 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-3 text-sm font-medium">Nenhuma conta Bling conectada</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Conecte a primeira unidade (ex.: Nadel CNC) para começar a sincronizar o
                      catálogo.
                    </p>
                  </div>
                )}

                {novaAberta && (
                  <form
                    onSubmit={conectarBling}
                    className="space-y-3 rounded-lg border border-border p-4"
                  >
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium">Conectar conta no Bling</p>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setNovaAberta(false)}
                      >
                        Cancelar
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Cada unidade usa um aplicativo Bling próprio — ou o mesmo aplicativo, com
                      contas diferentes. O client secret é também o segredo do webhook.
                    </p>
                    <div className="space-y-1.5">
                      <Label htmlFor="nome-conexao">Nome da conexão</Label>
                      <Input
                        id="nome-conexao"
                        value={nomeConexao}
                        onChange={(e) => setNomeConexao(e.target.value)}
                        placeholder="Ex.: Nadel CNC"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bling-client-id">Client ID do aplicativo Bling</Label>
                      <Input
                        id="bling-client-id"
                        value={blingClientId}
                        onChange={(e) => setBlingClientId(e.target.value)}
                        placeholder="Aba Informações do app → Client Id"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="bling-client-secret">Client Secret do aplicativo Bling</Label>
                      <Input
                        id="bling-client-secret"
                        type="password"
                        value={blingClientSecret}
                        onChange={(e) => setBlingClientSecret(e.target.value)}
                        placeholder="Também será o segredo do webhook HMAC"
                      />
                    </div>
                    <Button
                      type="submit"
                      disabled={!nomeConexao.trim() || !blingClientId || !blingClientSecret}
                      className="w-full sm:w-auto"
                    >
                      <Plug className="mr-1.5 size-4" aria-hidden="true" />
                      Conectar e autorizar
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>

          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle>Resumo do catálogo</CardTitle>
              <CardDescription>Soma de todas as unidades.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-1 gap-3 text-center">
                <div className="rounded-lg border border-border p-3">
                  <div className="text-xs text-muted-foreground">Produtos</div>
                  <div className="text-xl font-semibold">{bling.data?.catalogo.produtos ?? 0}</div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-border p-3">
                    <div className="text-xs text-muted-foreground">Kits</div>
                    <div className="text-xl font-semibold">{bling.data?.catalogo.kits ?? 0}</div>
                  </div>
                  <div className="rounded-lg border border-border p-3">
                    <div className="text-xs text-muted-foreground">Vínculos MLB</div>
                    <div className="text-xl font-semibold">
                      {bling.data?.catalogo.anuncios_mlb ?? 0}
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border p-3">
                <div className="mb-2 flex items-center gap-2">
                  <Webhook className="size-4 text-muted-foreground" aria-hidden="true" />
                  <span className="text-sm font-medium">Webhooks</span>
                </div>
                {webhooks?.filter((w) => w.provedor === 'bling').length ? (
                  <ul className="space-y-2">
                    {webhooks
                      .filter((w) => w.provedor === 'bling')
                      .map((w) => (
                        <li
                          key={w.id}
                          className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5"
                        >
                          <span className="truncate text-xs" title={w.nome_conexao ?? ''}>
                            {w.nome_conexao ?? 'Sem conexão'}
                          </span>
                          <Badge variant={w.ativo ? 'success' : 'danger'}>
                            {w.ativo ? 'Ativo' : 'Inativo'}
                          </Badge>
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Nenhum webhook configurado. Sem ele, as mudanças do Bling só chegam na
                    sincronização periódica.
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : (
        /* ---------- Aba Mercado Livre ---------- */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <ShoppingCart className="size-5" aria-hidden="true" />
                      Contas Mercado Livre
                    </CardTitle>
                    <CardDescription>
                      Importa as remessas Full e baixa as etiquetas. O catálogo de produtos vem
                      do Bling; o ML entra pelas remessas e pelos vínculos MLB↔SKU.
                    </CardDescription>
                  </div>
                  <Button size="sm" onClick={() => setNovaAberta((v) => !v)}>
                    <Plus className="mr-1.5 size-4" aria-hidden="true" />
                    Nova conta
                  </Button>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {conexoesMl.length > 0 ? (
                  <ul className="space-y-2">
                    {conexoesMl.map((conexao) => (
                      <li
                        key={conexao.id}
                        className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">{conexao.nome}</span>
                            {conexao.conectado ? (
                              <Badge variant="success">
                                <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                                Autorizado
                              </Badge>
                            ) : (
                              <Badge variant="warning">
                                <CircleAlert className="mr-1 size-3.5" aria-hidden="true" />
                                Pendente
                              </Badge>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {conexao.user_id
                              ? `Seller ID ${conexao.user_id} · autorizado em ${dataHora(conexao.conectado_em)}`
                              : 'Conta ainda não autorizada'}
                          </div>
                        </div>

                        <div className="flex gap-2">
                          {conexao.conectado && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => importarMl.mutate()}
                                disabled={importarMl.isPending}
                              >
                                <RefreshCw
                                  className={`mr-1.5 size-4 ${importarMl.isPending ? 'animate-spin' : ''}`}
                                  aria-hidden="true"
                                />
                                Importar remessas
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setDiagnosticoMl(null);
                                  diagnosticarMl.mutate(conexao.id);
                                }}
                                disabled={diagnosticarMl.isPending}
                              >
                                {diagnosticarMl.isPending ? (
                                  <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Stethoscope className="mr-1.5 size-4" aria-hidden="true" />
                                )}
                                Diagnosticar
                              </Button>
                            </>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="rounded-lg border border-dashed border-border p-8 text-center">
                    <ShoppingCart
                      className="mx-auto size-10 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <p className="mt-3 text-sm font-medium">Nenhuma conta Mercado Livre conectada</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Conecte a conta que recebe as remessas Full.
                    </p>
                  </div>
                )}

                {novaAberta && (
                  <form onSubmit={conectarMl} className="space-y-3 rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium">Conectar conta Mercado Livre</p>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setNovaAberta(false)}
                      >
                        Cancelar
                      </Button>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="ml-nome">Nome da conta</Label>
                      <Input
                        id="ml-nome"
                        value={mlNome}
                        onChange={(e) => setMlNome(e.target.value)}
                        placeholder="Ex.: Mercado Livre Nadel"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="ml-client-id">Client ID do aplicativo</Label>
                      <Input
                        id="ml-client-id"
                        value={mlClientId}
                        onChange={(e) => setMlClientId(e.target.value)}
                        placeholder="developers.mercadolivre.com.br → Gestão de aplicações"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="ml-client-secret">Client Secret do aplicativo</Label>
                      <Input
                        id="ml-client-secret"
                        type="password"
                        value={mlClientSecret}
                        onChange={(e) => setMlClientSecret(e.target.value)}
                      />
                    </div>
                    <Button
                      type="submit"
                      disabled={!mlNome.trim() || !mlClientId || !mlClientSecret}
                      className="w-full sm:w-auto"
                    >
                      <Plug className="mr-1.5 size-4" aria-hidden="true" />
                      Conectar e autorizar
                    </Button>
                  </form>
                )}

                {diagnosticoMl && (
                  <div className="rounded-lg border border-border p-4">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-sm font-medium">Diagnóstico Mercado Livre</span>
                      <Button variant="ghost" size="sm" onClick={() => setDiagnosticoMl(null)}>
                        Fechar
                      </Button>
                    </div>
                    <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-[11px] leading-relaxed">
                      {JSON.stringify(diagnosticoMl, null, 2)}
                    </pre>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle>Resumo</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-lg border border-border p-3 text-center">
                <div className="text-xs text-muted-foreground">Remessas Full</div>
                <div className="text-xl font-semibold">{ml.data?.remessas ?? 0}</div>
              </div>

              {ml.data?.ultima_sincronizacao && (
                <div className="rounded-lg border border-border p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">Última importação</span>
                    <Badge
                      variant={
                        ml.data.ultima_sincronizacao.status === 'concluido'
                          ? 'success'
                          : ml.data.ultima_sincronizacao.status === 'processando'
                            ? 'info'
                            : 'danger'
                      }
                    >
                      {ml.data.ultima_sincronizacao.status}
                    </Badge>
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    {dataHora(ml.data.ultima_sincronizacao.iniciado_em)} ·{' '}
                    {ml.data.ultima_sincronizacao.total_sincronizado} remessa(s)
                  </div>
                  {ml.data.ultima_sincronizacao.erro && (
                    <p className="mt-2 rounded bg-danger-bg p-2 text-danger-fg">
                      {ml.data.ultima_sincronizacao.erro}
                    </p>
                  )}
                </div>
              )}

              <div className="rounded-lg border border-border p-3">
                <div className="mb-2 flex items-center gap-2">
                  <Webhook className="size-4 text-muted-foreground" aria-hidden="true" />
                  <span className="text-sm font-medium">Webhooks</span>
                </div>
                {webhooks?.filter((w) => w.provedor === 'ml').length ? (
                  <ul className="space-y-2">
                    {webhooks
                      .filter((w) => w.provedor === 'ml')
                      .map((w) => (
                        <li
                          key={w.id}
                          className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5"
                        >
                          <span className="truncate text-xs">{w.nome_conexao ?? 'Sem conta'}</span>
                          <Badge variant={w.ativo ? 'success' : 'danger'}>
                            {w.ativo ? 'Ativo' : 'Inativo'}
                          </Badge>
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Nenhum webhook do Mercado Livre configurado.
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
