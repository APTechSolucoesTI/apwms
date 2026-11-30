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
  Trash2,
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
};

export function dataHora(valor: string | null | undefined): string {
  if (!valor) return '—';
  return new Date(valor).toLocaleString('pt-BR');
}

export function IntegracaoPage() {
  const queryClient = useQueryClient();
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [provedor, setProvedor] = useState('bling');
  const [url, setUrl] = useState('');
  const [segredo, setSegredo] = useState('');
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);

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

  const removerConexao = useMutation({
    mutationFn: async (id: string) => api(`/api/integrations/bling/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setMensagem('Conexão removida (o catálogo dela também foi removido).');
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

  const conexoes = bling.data?.conexoes ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Integrações</h1>
          <p className="text-sm text-muted-foreground">
            Cada unidade da Nadel tem sua própria conta no Bling, com credencial, token e catálogo
            próprios.
          </p>
        </div>
        {mensagem && (
          <p className="rounded-md bg-muted px-3 py-1.5 text-sm text-muted-foreground">{mensagem}</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* ---------- Lista de conexões Bling ---------- */}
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
                    {conexoes.length
                      ? `${conexoes.length} conexão(ões). Clique para ver o detalhe de cada unidade.`
                      : 'Nenhuma conta conectada ainda.'}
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
                  <Button size="sm" onClick={() => setNovaAberta((v) => !v)}>
                    <Plus className="mr-1.5 size-4" aria-hidden="true" />
                    Nova conexão
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {conexoes.length > 0 && (
                <ul className="space-y-2">
                  {conexoes.map((conexao) => (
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

                        <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}

              {conexoes.length === 0 && (
                <div className="rounded-lg border border-dashed border-border p-8 text-center">
                  <Building2 className="mx-auto size-10 text-muted-foreground" aria-hidden="true" />
                  <p className="mt-3 text-sm font-medium">Nenhuma conta Bling conectada</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Conecte a primeira unidade (ex.: Nadel CNC) para começar a sincronizar o catálogo.
                  </p>
                </div>
              )}

              {/* Formulário de nova conexão */}
              {novaAberta && (
                <form onSubmit={conectarBling} className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium">Conectar conta no Bling</p>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setNovaAberta(false)}>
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

        {/* ---------- Resumo ---------- */}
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
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium">Webhooks</span>
                <Link to="/settings/integracao">
                  <Button variant="ghost" size="sm">
                    Gerenciar
                  </Button>
                </Link>
              </div>
              {webhooks.length ? (
                <ul className="space-y-2">
                  {webhooks.map((w) => (
                    <li
                      key={w.id}
                      className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5"
                    >
                      <span className="truncate text-xs" title={w.url}>
                        {w.provedor}
                      </span>
                      <Badge variant={w.ativo ? 'success' : 'danger'}>
                        {w.ativo ? 'Ativo' : 'Inativo'}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Nenhum webhook cadastrado. Sem ele, as mudanças do Bling só chegam na
                  sincronização periódica.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ---------- Configuração do webhook ---------- */}
      <Card>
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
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
            </div>
            <Button type="submit" disabled={!url || !segredo}>
              Salvar webhook
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
