import { createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw,
  Plug,
  CheckCircle2,
  CircleAlert,
  Loader2,
  Stethoscope,
  Plus,
  Trash2,
  Building2,
  Package,
  Boxes,
  Link2,
  Webhook,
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
  atualizado_em: string;
  empresa_bling_id: string | null;
  empresa_bling_nome: string | null;
  escopos: string[] | null;
  ultima_sincronizacao: SyncInfo | null;
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
};

type BlingStatus = {
  conexoes: ConexaoBling[];
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
  conectado: boolean;
  tem_credenciais: boolean;
  autorizacao_pendente: boolean;
  ultima_sincronizacao: SyncInfo | null;
};

function dataHora(valor: string | null | undefined): string {
  if (!valor) return '—';
  return new Date(valor).toLocaleString('pt-BR');
}

function IntegracaoPage() {
  const queryClient = useQueryClient();
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [provedor, setProvedor] = useState('bling');
  const [url, setUrl] = useState('');
  const [segredo, setSegredo] = useState('');
  const [mlClientId, setMlClientId] = useState('');
  const [mlClientSecret, setMlClientSecret] = useState('');
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [diagnostico, setDiagnostico] = useState<Record<string, unknown> | null>(null);
  const [conexaoAberta, setConexaoAberta] = useState<string | null>(null);

  // Formulário de nova conexão Bling
  const [nomeConexao, setNomeConexao] = useState('');
  const [blingClientId, setBlingClientId] = useState('');
  const [blingClientSecret, setBlingClientSecret] = useState('');

  const mlStatus = useQuery({
    queryKey: ['integracao-ml'],
    queryFn: async () =>
      api<{
        conectado: boolean;
        integracao: { conectado_em: string | null } | null;
      }>('/api/integrations/ml'),
    refetchInterval: 15000,
  });

  const mlSyncs = useQuery({
    queryKey: ['sincronizacoes-ml'],
    queryFn: async () =>
      api<
        {
          id: string;
          status: string;
          total_sincronizado: number;
          erro: string | null;
          iniciado_em: string;
        }[]
      >('/api/integrations/ml/syncs'),
    refetchInterval: 15000,
  });

  const mlUltimaSync = mlSyncs.data?.[0];

  const bling = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () => api<BlingStatus>('/api/integrations/bling'),
    refetchInterval: 15000,
  });

  const importarMl = useMutation({
    mutationFn: async () => api('/api/remessas-full/importar', { method: 'POST' }),
    onSuccess: () => {
      setMensagem('Importação enfileirada.');
      queryClient.invalidateQueries({ queryKey: ['sincronizacoes-ml'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao solicitar importação.'),
  });

  /** Sincroniza uma conexão específica. Sem argumento, sincroniza todas. */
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

  const diagnosticar = useMutation({
    mutationFn: async (integracaoId?: string) =>
      api<Record<string, unknown>>('/api/integrations/bling/diagnostico', {
        method: 'POST',
        body: integracaoId ? { integracaoId } : {},
      }),
    onSuccess: (dados) => setDiagnostico(dados),
    onError: (erro: any) => setDiagnostico({ erro: erro?.message ?? 'Falha no diagnóstico.' }),
  });

  const removerConexao = useMutation({
    mutationFn: async (id: string) => api(`/api/integrations/bling/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setMensagem('Conexão removida (o catálogo dela também foi removido).');
      setConexaoAberta(null);
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao remover a conexão.'),
  });

  const carregarWebhooks = useCallback(async () => {
    try {
      setWebhooks(await api<any[]>('/api/webhooks'));
    } catch {
      setWebhooks([]);
    }
  }, []);

  useEffect(() => {
    void carregarWebhooks();
  }, [carregarWebhooks]);

  async function salvarWebhook(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/api/webhooks', {
        method: 'POST',
        body: { provedor, url, segredo, ativo: true, eventos: [] },
      });
      await carregarWebhooks();
      setUrl('');
      setSegredo('');
      setMensagem('Webhook salvo.');
    } catch (erro: any) {
      setMensagem(erro?.message ?? 'Erro ao salvar webhook.');
    }
  }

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

  async function conectarMl(e: React.FormEvent) {
    e.preventDefault();
    setMensagem(null);
    try {
      const dados = await api<{ authorizeUrl: string }>('/api/integrations/ml/connect', {
        method: 'POST',
        body: { client_id: mlClientId, client_secret: mlClientSecret },
      });
      window.location.replace(dados.authorizeUrl);
    } catch (erro: any) {
      setMensagem(erro?.message ?? 'Erro ao iniciar conexão com o Mercado Livre.');
    }
  }

  const conexoes = bling.data?.conexoes ?? [];
  const semConexao = conexoes.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Integrações</h1>
          <p className="text-sm text-muted-foreground">
            Cada unidade da Nadel tem sua própria conta no Bling, com credencial, token e catálogo
            próprios. As conexões são independentes: sincronizar uma não afeta a outra.
          </p>
        </div>
        {mensagem && (
          <p className="rounded-md bg-muted px-3 py-1.5 text-sm text-muted-foreground">{mensagem}</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* ---------- Bling ---------- */}
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Building2 className="size-5" aria-hidden="true" />
                    Bling
                  </CardTitle>
                  <CardDescription>
                    Produtos, kits, estoque, primeira localização, fotos e o vínculo MLB ↔ SKU.
                  </CardDescription>
                </div>
                <div className="flex gap-2">
                  {conexoes.length > 1 && (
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
                  <Button size="sm" onClick={() => setConexaoAberta(conexaoAberta === 'nova' ? null : 'nova')}>
                    <Plus className="mr-1.5 size-4" aria-hidden="true" />
                    Nova conexão
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {semConexao ? (
                <div className="rounded-lg border border-dashed border-border p-8 text-center">
                  <Building2 className="mx-auto size-10 text-muted-foreground" aria-hidden="true" />
                  <p className="mt-3 text-sm font-medium">Nenhuma conta Bling conectada</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Conecte a primeira unidade (ex.: Nadel CNC) para começar a sincronizar o catálogo.
                  </p>
                </div>
              ) : (
                <>
                  {/* Totais da empresa */}
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="rounded-lg border border-border p-3">
                      <div className="text-xs text-muted-foreground">Produtos</div>
                      <div className="text-xl font-semibold">
                        {bling.data?.catalogo.produtos ?? 0}
                      </div>
                    </div>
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

                  {/* Lista de conexões */}
                  <ul className="space-y-3">
                    {conexoes.map((conexao) => {
                      const aberta = conexaoAberta === conexao.id;
                      const ultima = conexao.ultima_sincronizacao;
                      return (
                        <li
                          key={conexao.id}
                          className="rounded-lg border border-border bg-card"
                        >
                          <div className="flex flex-wrap items-center gap-3 p-4">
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
                                    Autorização pendente
                                  </Badge>
                                ) : (
                                  <Badge variant="danger">
                                    <CircleAlert className="mr-1 size-3.5" aria-hidden="true" />
                                    Não conectado
                                  </Badge>
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                                {conexao.empresa_bling_nome && (
                                  <span>Conta no Bling: {conexao.empresa_bling_nome}</span>
                                )}
                                <span className="font-mono">{conexao.client_id}</span>
                                <span>
                                  {conexao.conectado
                                    ? `Autorizado em ${dataHora(conexao.conectado_em)}`
                                    : 'Credenciais salvas, conta ainda não autorizada'}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-4 text-center">
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                <Package className="size-4" aria-hidden="true" />
                                <span className="font-semibold text-foreground">
                                  {conexao.catalogo.produtos}
                                </span>
                                produtos
                              </div>
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                <Boxes className="size-4" aria-hidden="true" />
                                <span className="font-semibold text-foreground">
                                  {conexao.catalogo.kits}
                                </span>
                                kits
                              </div>
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                <Link2 className="size-4" aria-hidden="true" />
                                <span className="font-semibold text-foreground">
                                  {conexao.catalogo.anuncios_mlb}
                                </span>
                                MLB
                              </div>
                            </div>

                            <div className="flex gap-2">
                              {conexao.conectado && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => sincronizar.mutate(conexao.id)}
                                  disabled={sincronizar.isPending}
                                >
                                  <RefreshCw
                                    className={`mr-1.5 size-4 ${sincronizar.isPending ? 'animate-spin' : ''}`}
                                    aria-hidden="true"
                                  />
                                  Sincronizar
                                </Button>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setDiagnostico(null);
                                  diagnosticar.mutate(conexao.id);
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
                                variant="ghost"
                                size="sm"
                                onClick={() => setConexaoAberta(aberta ? null : conexao.id)}
                              >
                                {aberta ? 'Fechar' : 'Detalhes'}
                              </Button>
                            </div>
                          </div>

                          {aberta && (
                            <div className="space-y-3 border-t border-border p-4">
                              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                                <div>
                                  <dt className="text-muted-foreground">Última sync</dt>
                                  <dd>{dataHora(ultima?.iniciado_em)}</dd>
                                </div>
                                <div>
                                  <dt className="text-muted-foreground">Produtos sincronizados</dt>
                                  <dd>{ultima?.total_sincronizado ?? 0}</dd>
                                </div>
                                <div>
                                  <dt className="text-muted-foreground">Erros</dt>
                                  <dd className={ultima && ultima.total_erro > 0 ? 'text-danger-fg' : ''}>
                                    {ultima?.total_erro ?? 0}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-muted-foreground">Duração</dt>
                                  <dd>
                                    {ultima?.detalhes?.duracao_ms
                                      ? `${Math.round(Number(ultima.detalhes.duracao_ms) / 1000)}s`
                                      : '—'}
                                  </dd>
                                </div>
                              </dl>

                              {ultima?.erro && (
                                <p className="rounded-md bg-danger-bg p-2 text-xs text-danger-fg">
                                  {ultima.erro}
                                </p>
                              )}

                              {ultima?.detalhes && Object.keys(ultima.detalhes).length > 0 && (
                                <details>
                                  <summary className="cursor-pointer text-xs text-muted-foreground">
                                    Detalhes da execução
                                  </summary>
                                  <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-2 text-[11px]">
                                    {JSON.stringify(ultima.detalhes, null, 2)}
                                  </pre>
                                </details>
                              )}

                              <div className="flex justify-end">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-danger-fg"
                                  onClick={() => removerConexao.mutate(conexao.id)}
                                  disabled={removerConexao.isPending}
                                >
                                  <Trash2 className="mr-1.5 size-4" aria-hidden="true" />
                                  Remover conexão
                                </Button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}

              {diagnostico && (
                <div className="rounded-lg border border-border p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-medium">Diagnóstico da conexão</span>
                    <Button variant="ghost" size="sm" onClick={() => setDiagnostico(null)}>
                      Fechar
                    </Button>
                  </div>
                  <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-[11px] leading-relaxed">
                    {JSON.stringify(diagnostico, null, 2)}
                  </pre>
                </div>
              )}

              {/* Formulário de conexão (nova ou reconexão) */}
              {conexaoAberta === 'nova' && (
                <form onSubmit={conectarBling} className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium">Conectar conta no Bling</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setConexaoAberta(null)}
                    >
                      Cancelar
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Cada unidade (Nadel CNC, Pneumática, Ferramentas) usa um aplicativo Bling
                    próprio — ou o mesmo aplicativo, com contas diferentes.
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
                      placeholder="Mesma credencial usada como segredo do webhook HMAC"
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

        {/* ---------- Mercado Livre ---------- */}
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>Mercado Livre</CardTitle>
            <CardDescription>Importa remessas Full e baixa etiquetas.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {mlStatus.data?.conectado ? (
              <>
                <Badge variant="success">
                  <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                  Conectado
                </Badge>
                <p className="text-xs text-muted-foreground">
                  {mlStatus.data.integracao?.conectado_em
                    ? `Autorizado em ${dataHora(mlStatus.data.integracao.conectado_em)}`
                    : 'Conta Mercado Livre autorizada.'}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => importarMl.mutate()}
                  disabled={importarMl.isPending}
                >
                  <RefreshCw
                    className={`mr-1.5 size-4 ${importarMl.isPending ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Importar remessas agora
                </Button>
              </>
            ) : (
              <form onSubmit={conectarMl} className="space-y-3">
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
                <Button type="submit" className="w-full" disabled={!mlClientId || !mlClientSecret}>
                  <Plug className="mr-1.5 size-4" aria-hidden="true" />
                  Conectar ML
                </Button>
              </form>
            )}
            {mlUltimaSync && (
              <div className="rounded-lg border border-border p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium">Última importação</span>
                  <Badge
                    variant={
                      mlUltimaSync.status === 'concluido'
                        ? 'success'
                        : mlUltimaSync.status === 'processando'
                          ? 'info'
                          : 'danger'
                    }
                  >
                    {mlUltimaSync.status}
                  </Badge>
                </div>
                <div className="mt-1 text-muted-foreground">
                  {dataHora(mlUltimaSync.iniciado_em)} · {mlUltimaSync.total_sincronizado} remessa(s)
                </div>
                {mlUltimaSync.erro && (
                  <p className="mt-2 rounded bg-danger-bg p-2 text-danger-fg">{mlUltimaSync.erro}</p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ---------- Webhooks ---------- */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Webhook className="size-5" aria-hidden="true" />
              Configurar webhook
            </CardTitle>
            <CardDescription>
              O segredo deve ser o Client Secret do aplicativo (é ele que assina o HMAC do Bling).
              Cadastre o webhook no painel do aplicativo Bling de cada unidade, apontando para a URL
              abaixo.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={salvarWebhook} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="provedor">Provedor</Label>
                <select
                  id="provedor"
                  value={provedor}
                  onChange={(e) => setProvedor(e.target.value)}
                  className="border border-input bg-background rounded-md px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="bling">Bling</option>
                  <option value="ml">Mercado Livre</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="url-webhook">URL do webhook</Label>
                <Input
                  id="url-webhook"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://seu-dominio/api/webhooks/bling"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="segredo-webhook">Segredo (HMAC)</Label>
                <Input
                  id="segredo-webhook"
                  type="password"
                  value={segredo}
                  onChange={(e) => setSegredo(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={!url || !segredo}>
                Salvar webhook
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>Webhooks cadastrados</CardTitle>
          </CardHeader>
          <CardContent>
            {webhooks.length ? (
              <ul className="space-y-3">
                {webhooks.map((w) => (
                  <li key={w.id} className="p-3 rounded-lg border border-border bg-muted/50">
                    <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                      <div className="min-w-0">
                        <div className="font-semibold text-sm">{w.provedor}</div>
                        <div className="text-xs text-muted-foreground truncate" title={w.url}>
                          {w.url}
                        </div>
                      </div>
                      <Badge variant={w.ativo ? 'success' : 'danger'}>
                        {w.ativo ? 'Ativo' : 'Inativo'}
                      </Badge>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="py-8 text-center text-muted-foreground">
                Nenhum webhook cadastrado.
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
