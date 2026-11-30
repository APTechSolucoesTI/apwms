import { createFileRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Plug, CheckCircle2, CircleAlert, Loader2, Link2, Stethoscope } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/settings/integracao')({
  component: IntegracaoPage,
});

type BlingStatus = {
  conectado: boolean;
  tem_credenciais: boolean;
  autorizacao_pendente: boolean;
  integracao: {
    client_id: string;
    conectado_em: string | null;
    atualizado_em: string;
    empresa_bling_id: string | null;
    escopos: string[] | null;
  } | null;
  ultima_sincronizacao: {
    id: string;
    status: string;
    total_encontrado: number;
    total_sincronizado: number;
    total_erro: number;
    detalhes: Record<string, unknown>;
    erro: string | null;
    iniciado_em: string;
    finalizado_em: string | null;
  } | null;
  catalogo: { produtos: number; kits: number; anuncios_mlb: number };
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
  const [blingClientId, setBlingClientId] = useState('');
  const [blingClientSecret, setBlingClientSecret] = useState('');
  const [mlClientId, setMlClientId] = useState('');
  const [mlClientSecret, setMlClientSecret] = useState('');
  const [mensagem, setMensagem] = useState<string | null>(null);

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

  const importarMl = useMutation({
    mutationFn: async () => api('/api/remessas-full/importar', { method: 'POST' }),
    onSuccess: () => {
      setMensagem('Importação enfileirada.');
      queryClient.invalidateQueries({ queryKey: ['sincronizacoes-ml'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao solicitar importação.'),
  });

  const bling = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () => api<BlingStatus>('/api/integrations/bling'),
    refetchInterval: 15000,
  });

  const sincronizar = useMutation({
    mutationFn: async () => api('/api/integrations/bling/sync', { method: 'POST' }),
    onSuccess: () => {
      setMensagem('Sincronização enfileirada. O status atualiza em alguns segundos.');
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao solicitar sincronização.'),
  });

  const diagnosticar = useMutation({
    mutationFn: async () => api<Record<string, unknown>>('/api/integrations/bling/diagnostico', { method: 'POST' }),
    onSuccess: (dados) => setDiagnostico(dados),
    onError: (erro: any) => setDiagnostico({ erro: erro?.message ?? 'Falha no diagnóstico.' }),
  });

  const [diagnostico, setDiagnostico] = useState<Record<string, unknown> | null>(null);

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
        body: { client_id: blingClientId, client_secret: blingClientSecret },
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

  const status = bling.data;
  const ultima = status?.ultima_sincronizacao;
  const conectando = bling.isPending;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Configurações de Integrações</h1>
          <p className="text-sm text-muted-foreground">
            Conecte o Bling e o Mercado Livre e acompanhe o estado real de cada sincronização.
          </p>
        </div>
        {mensagem && <p className="text-sm text-muted-foreground">{mensagem}</p>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Bling</CardTitle>
            <CardDescription>
              Sincroniza produtos, kits, estoque, localizações e o vínculo MLB ↔ SKU.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/50 p-4">
              {conectando ? (
                <Badge variant="neutral">
                  <Loader2 className="mr-1 size-3.5 animate-spin" aria-hidden="true" />
                  Verificando
                </Badge>
              ) : status?.conectado ? (
                <Badge variant="success">
                  <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                  Autorizado
                </Badge>
              ) : status?.autorizacao_pendente ? (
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
              <div className="text-xs text-muted-foreground">
                {status?.conectado && status.integracao?.conectado_em
                  ? `Autorizado em ${dataHora(status.integracao.conectado_em)}`
                  : status?.autorizacao_pendente
                    ? 'As credenciais foram salvas, mas a conta ainda não foi autorizada no Bling.'
                    : 'Nenhuma conta Bling autorizada.'}
              </div>
              <div className="ml-auto flex gap-2">
                {status?.conectado && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => sincronizar.mutate()}
                    disabled={sincronizar.isPending}
                  >
                    <RefreshCw
                      className={`mr-1.5 size-4 ${sincronizar.isPending ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    Sincronizar agora
                  </Button>
                )}
                {status?.tem_credenciais && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => diagnosticar.mutate()}
                    disabled={diagnosticar.isPending}
                  >
                    {diagnosticar.isPending ? (
                      <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Stethoscope className="mr-1.5 size-4" aria-hidden="true" />
                    )}
                    Diagnosticar
                  </Button>
                )}
              </div>
            </div>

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

            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-lg border border-border p-3">
                <div className="text-xs text-muted-foreground">Produtos</div>
                <div className="text-xl font-semibold">{status?.catalogo.produtos ?? 0}</div>
              </div>
              <div className="rounded-lg border border-border p-3">
                <div className="text-xs text-muted-foreground">Kits</div>
                <div className="text-xl font-semibold">{status?.catalogo.kits ?? 0}</div>
              </div>
              <div className="rounded-lg border border-border p-3">
                <div className="text-xs text-muted-foreground">Vínculos MLB</div>
                <div className="text-xl font-semibold">{status?.catalogo.anuncios_mlb ?? 0}</div>
              </div>
            </div>

            {ultima && (
              <div className="rounded-lg border border-border p-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-medium">Última sincronização</span>
                  <Badge
                    variant={
                      ultima.status === 'concluido'
                        ? 'success'
                        : ultima.status === 'processando'
                          ? 'info'
                          : 'danger'
                    }
                  >
                    {ultima.status === 'concluido'
                      ? 'Concluída'
                      : ultima.status === 'processando'
                        ? 'Em andamento'
                        : 'Com erro'}
                  </Badge>
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                  <div>
                    <dt className="text-muted-foreground">Iniciada</dt>
                    <dd>{dataHora(ultima.iniciado_em)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Finalizada</dt>
                    <dd>{dataHora(ultima.finalizado_em)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Produtos</dt>
                    <dd>{ultima.total_sincronizado}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Erros</dt>
                    <dd className={ultima.total_erro > 0 ? 'text-danger-fg' : ''}>
                      {ultima.total_erro}
                    </dd>
                  </div>
                </dl>
                {ultima.erro && (
                  <p className="mt-3 rounded-md bg-danger-bg p-2 text-xs text-danger-fg">
                    {ultima.erro}
                  </p>
                )}
                {ultima.detalhes && Object.keys(ultima.detalhes).length > 0 && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                      Detalhes da execução
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-2 text-[11px]">
                      {JSON.stringify(ultima.detalhes, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            )}

            <form onSubmit={conectarBling} className="space-y-3 rounded-lg border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">
                  {status?.conectado ? 'Reconectar ou trocar de aplicativo' : 'Conectar conta Bling'}
                </p>
                {status?.conectado && (
                  <Badge variant="success">
                    <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
                    Autorizado
                  </Badge>
                )}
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
                disabled={!blingClientId || !blingClientSecret}
                className="w-full sm:w-auto"
              >
                <Plug className="mr-1.5 size-4" aria-hidden="true" />
                {status?.conectado ? 'Reconectar' : 'Conectar Bling'}
              </Button>
              {status?.integracao?.client_id && (
                <p className="text-xs text-muted-foreground">
                  Client ID atual: <span className="font-mono">{status.integracao.client_id}</span>
                </p>
              )}
            </form>
          </CardContent>
        </Card>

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

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Configurar webhook</CardTitle>
            <CardDescription>
              O segredo deve ser o Client Secret do aplicativo (é ele que assina o HMAC do Bling).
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
