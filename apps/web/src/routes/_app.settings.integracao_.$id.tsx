import { createFileRoute, Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  RefreshCw,
  CheckCircle2,
  CircleAlert,
  Loader2,
  Stethoscope,
  Pencil,
  Trash2,
  Webhook,
  Package,
  Boxes,
  Link2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/settings/integracao_/$id')({
  component: ConexaoDetalhePage,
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

function dataHora(valor: string | null | undefined): string {
  if (!valor) return '—';
  return new Date(valor).toLocaleString('pt-BR');
}

function ConexaoDetalhePage() {
  const { id } = useParams({ from: '/_app/settings/integracao_/$id' });
  const queryClient = useQueryClient();
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [diagnostico, setDiagnostico] = useState<Record<string, unknown> | null>(null);
  const [editando, setEditando] = useState(false);
  const [novoNome, setNovoNome] = useState('');
  const [urlWebhook, setUrlWebhook] = useState('');

  /** Webhook desta conexão (o segredo é o client secret da própria conexão). */
  const { data: webhook } = useQuery({
    queryKey: ['webhooks'],
    queryFn: async () =>
      api<
        {
          id: string;
          url: string;
          ativo: boolean;
          integracao_id: string | null;
          nome_conexao: string | null;
        }[]
      >('/api/webhooks'),
    select: (lista) => lista.find((w) => w.integracao_id === id) ?? null,
  });

  const salvarWebhook = useMutation({
    mutationFn: async () =>
      api('/api/webhooks', {
        method: 'POST',
        body: {
          provedor: 'bling',
          url: urlWebhook.trim(),
          integracaoId: id,
          ativo: true,
          eventos: [],
        },
      }),
    onSuccess: () => {
      setMensagem('Webhook salvo para esta conexão.');
      queryClient.invalidateQueries({ queryKey: ['webhooks'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao salvar o webhook.'),
  });

  const removerWebhook = useMutation({
    mutationFn: async () => {
      if (!webhook) return;
      await api(`/api/webhooks/${webhook.id}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      setMensagem('Webhook removido.');
      queryClient.invalidateQueries({ queryKey: ['webhooks'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao remover o webhook.'),
  });

  const { data: bling, isPending } = useQuery({
    queryKey: ['integracao-bling'],
    queryFn: async () =>
      api<{ conexoes: ConexaoBling[] }>('/api/integrations/bling'),
    refetchInterval: 15000,
  });

  const conexao = bling?.conexoes.find((c) => c.id === id);

  const sincronizar = useMutation({
    mutationFn: async () =>
      api('/api/integrations/bling/sync', {
        method: 'POST',
        body: { integracaoId: id },
      }),
    onSuccess: () => {
      setMensagem('Sincronização enfileirada. O status atualiza em alguns segundos.');
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao solicitar sincronização.'),
  });

  const renomear = useMutation({
    mutationFn: async (nome: string) =>
      api(`/api/integrations/bling/${id}`, {
        method: 'PATCH',
        body: { nome },
      }),
    onSuccess: () => {
      setMensagem('Conexão renomeada.');
      setEditando(false);
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao renomear a conexão.'),
  });

  const diagnosticar = useMutation({
    mutationFn: async () =>
      api<Record<string, unknown>>('/api/integrations/bling/diagnostico', {
        method: 'POST',
        body: { integracaoId: id },
      }),
    onSuccess: (dados) => setDiagnostico(dados),
    onError: (erro: any) => setDiagnostico({ erro: erro?.message ?? 'Falha no diagnóstico.' }),
  });

  const remover = useMutation({
    mutationFn: async () => api(`/api/integrations/bling/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setMensagem('Conexão removida.');
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
    },
    onError: (erro: any) => setMensagem(erro?.message ?? 'Erro ao remover a conexão.'),
  });

  if (isPending) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  if (!conexao) {
    return (
      <div className="space-y-4">
        <Link to="/settings/integracao">
          <Button variant="outline" size="sm">
            ← Voltar
          </Button>
        </Link>
        <p className="text-sm text-muted-foreground">Conexão não encontrada.</p>
      </div>
    );
  }

  const ultima = conexao.ultima_sincronizacao;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-3">
          <Link to="/settings/integracao">
            <Button variant="outline" size="icon" aria-label="Voltar">
              <ArrowLeft className="size-5" aria-hidden="true" />
            </Button>
          </Link>
          <div>
            {editando ? (
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (novoNome.trim()) renomear.mutate(novoNome.trim());
                }}
              >
                <Input
                  value={novoNome}
                  onChange={(e) => setNovoNome(e.target.value)}
                  placeholder="Nome da conexão"
                  aria-label="Nome da conexão"
                  className="h-9 w-56"
                  autoFocus
                />
                <Button type="submit" size="sm" disabled={!novoNome.trim() || renomear.isPending}>
                  Salvar
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Cancelar"
                  onClick={() => setEditando(false)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </form>
            ) : (
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-semibold tracking-tight">{conexao.nome}</h1>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Renomear conexão"
                  onClick={() => {
                    setNovoNome(conexao.nome);
                    setEditando(true);
                  }}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                </Button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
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
              <span className="text-xs text-muted-foreground">
                {conexao.empresa_bling_nome ?? 'Conta no Bling não identificada'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex gap-2">
          {conexao.conectado && (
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
              Sincronizar
            </Button>
          )}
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
        </div>
      </div>

      {mensagem && (
        <p className="rounded-md bg-muted px-3 py-1.5 text-sm text-muted-foreground">{mensagem}</p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Catálogo</CardTitle>
              <CardDescription>
                Os números desta conexão. Cada unidade tem o seu catálogo, separado das demais.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-lg border border-border p-3">
                  <Package className="mx-auto size-4 text-muted-foreground" aria-hidden="true" />
                  <div className="mt-1 text-xs text-muted-foreground">Produtos</div>
                  <div className="text-xl font-semibold">{conexao.catalogo.produtos}</div>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <Boxes className="mx-auto size-4 text-muted-foreground" aria-hidden="true" />
                  <div className="mt-1 text-xs text-muted-foreground">Kits</div>
                  <div className="text-xl font-semibold">{conexao.catalogo.kits}</div>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <Link2 className="mx-auto size-4 text-muted-foreground" aria-hidden="true" />
                  <div className="mt-1 text-xs text-muted-foreground">Vínculos MLB</div>
                  <div className="text-xl font-semibold">{conexao.catalogo.anuncios_mlb}</div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Webhook desta conexão: o segredo é o client_secret do aplicativo
              desta unidade, então ele não é digitado — é o do app já conectado. */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Webhook className="size-5" aria-hidden="true" />
                Webhook
              </CardTitle>
              <CardDescription>
                Cadastre esta URL no painel do aplicativo Bling desta unidade, em
                &quot;Webhooks&quot;. A assinatura é validada com o client secret do
                aplicativo — não há o que digitar aqui.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="url-webhook-conexao">URL do webhook</Label>
                <div className="flex gap-2">
                  <Input
                    id="url-webhook-conexao"
                    value={urlWebhook}
                    onChange={(e) => setUrlWebhook(e.target.value)}
                    placeholder="https://apwms.aptechinfo.app.br/api/webhooks/bling"
                  />
                  <Button
                    onClick={() => salvarWebhook.mutate()}
                    disabled={!urlWebhook.trim() || salvarWebhook.isPending}
                  >
                    {salvarWebhook.isPending ? 'Salvando…' : 'Salvar'}
                  </Button>
                </div>
              </div>

              {webhook ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/50 p-3">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs" title={webhook.url}>
                      {webhook.url}
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      Segredo: client secret desta aplicação. Assinatura validada
                      automaticamente.
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant={webhook.ativo ? 'success' : 'danger'}>
                      {webhook.ativo ? 'Ativo' : 'Inativo'}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remover webhook"
                      onClick={() => removerWebhook.mutate()}
                      disabled={removerWebhook.isPending}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-fg">
                  Nenhum webhook configurado para esta conexão. Sem ele, as mudanças feitas
                  no Bling só chegam ao WMS na sincronização periódica.
                </p>
              )}
            </CardContent>
          </Card>

          {ultima && (
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>Última sincronização</CardTitle>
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
              </CardHeader>
              <CardContent className="space-y-3">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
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
                  <p className="rounded-md bg-danger-bg p-2 text-xs text-danger-fg">{ultima.erro}</p>
                )}
                {ultima.detalhes && Object.keys(ultima.detalhes).length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                      Detalhes da execução
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-2 text-[11px]">
                      {JSON.stringify(ultima.detalhes, null, 2)}
                    </pre>
                  </details>
                )}
              </CardContent>
            </Card>
          )}

          {diagnostico && (
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>Diagnóstico da conexão</CardTitle>
                  <Button variant="ghost" size="sm" onClick={() => setDiagnostico(null)}>
                    Fechar
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 text-[11px] leading-relaxed">
                  {JSON.stringify(diagnostico, null, 2)}
                </pre>
              </CardContent>
            </Card>
          )}
        </div>

        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>Conexão</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <dl className="space-y-2 text-xs">
              <div>
                <dt className="text-muted-foreground">Client ID</dt>
                <dd className="font-mono break-all">{conexao.client_id}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">ID da empresa no Bling</dt>
                <dd className="font-mono break-all">{conexao.empresa_bling_id ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Autorizado em</dt>
                <dd>{dataHora(conexao.conectado_em)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Escopos</dt>
                <dd>{conexao.escopos?.join(', ') || '—'}</dd>
              </div>
            </dl>

            <div className="border-t border-border pt-3">
              <Button
                variant="ghost"
                size="sm"
                className="w-full text-danger-fg"
                onClick={() => remover.mutate()}
                disabled={remover.isPending}
              >
                <Trash2 className="mr-1.5 size-4" aria-hidden="true" />
                Remover conexão
              </Button>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Remove a conexão e o catálogo sincronizado dela.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
