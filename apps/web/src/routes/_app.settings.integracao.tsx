import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/settings/integracao')({
  component: IntegracaoPage,
});

function IntegracaoPage() {
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [provedor, setProvedor] = useState('bling');
  const [url, setUrl] = useState('');
  const [segredo, setSegredo] = useState('');

  // Bling OAuth state
  const [blingClientId, setBlingClientId] = useState('');
  const [blingClientSecret, setBlingClientSecret] = useState('');
  const [blingConectado, setBlingConectado] = useState(false);

  async function carregar() {
    try {
      const data = await api<any[]>('/api/webhooks');
      setWebhooks(data);
    } catch {
      setWebhooks([]);
    }
    try {
      const integracao = await api<{ conectado: boolean }>('/api/integrations/bling');
      setBlingConectado(!!integracao.conectado);
    } catch {
      setBlingConectado(false);
    }
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/api/webhooks', {
        method: 'POST',
        body: { provedor, url, segredo, ativo: true, eventos: [] },
      });
      await carregar();
      setUrl('');
      setSegredo('');
    } catch (err: any) {
      alert(err?.message || 'Erro ao salvar webhook.');
    }
  }

  async function conectarBling(e: React.FormEvent) {
    e.preventDefault();
    try {
      const data = await api<{ authorizeUrl: string }>('/api/integrations/bling/connect', {
        method: 'POST',
        body: { client_id: blingClientId, client_secret: blingClientSecret },
      });
      window.location.replace(data.authorizeUrl);
    } catch (err: any) {
      alert(err?.message || 'Erro ao iniciar conexão com o Bling.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Configurações de Integrações</h1>
        <p className="text-sm text-muted-foreground">Configure os webhooks do Bling e do Mercado Livre.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Configurar webhook</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={salvar} className="space-y-4">
              <div className="space-y-2">
                <Label>Provedor</Label>
                <select
                  value={provedor}
                  onChange={(e) => setProvedor(e.target.value)}
                  className="border border-input bg-background rounded-md px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="bling">Bling</option>
                  <option value="ml">Mercado Livre</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label>URL do webhook</Label>
                <Input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://seu-dominio/api/webhooks/bling"
                />
              </div>
              <div className="space-y-2">
                <Label>Segredo (HMAC)</Label>
                <Input type="password" value={segredo} onChange={(e) => setSegredo(e.target.value)} />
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
                      <div>
                        <div className="font-semibold text-sm">{w.provedor}</div>
                        <div className="text-xs text-muted-foreground truncate" title={w.url}>{w.url}</div>
                      </div>
                      <Badge variant={w.ativo ? 'success' : 'danger'}>{w.ativo ? 'Ativo' : 'Inativo'}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-center py-8 text-muted-foreground">Nenhum webhook cadastrado.</div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Integrações OAuth</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-lg border border-border bg-muted/50">
            <div className="font-semibold text-sm">Bling</div>
            <p className="text-xs text-muted-foreground mt-1">
              Sincroniza produtos, kits, estoque e localizações.
            </p>
            {blingConectado ? (
              <div className="mt-3 flex items-center gap-2">
                <Badge variant="success">Conectado</Badge>
              </div>
            ) : (
              <form onSubmit={conectarBling} className="mt-3 space-y-2 w-full">
                <div className="space-y-2">
                  <Label htmlFor="bling-client-id">Client ID do Bling</Label>
                  <Input
                    id="bling-client-id"
                    value={blingClientId}
                    onChange={(e) => setBlingClientId(e.target.value)}
                    placeholder="Seu client_id do aplicativo Bling"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="bling-client-secret">Client Secret do Bling</Label>
                  <Input
                    id="bling-client-secret"
                    type="password"
                    value={blingClientSecret}
                    onChange={(e) => setBlingClientSecret(e.target.value)}
                    placeholder="Seu client_secret do aplicativo Bling"
                  />
                </div>
                <Button type="submit" className="w-full" disabled={!blingClientId || !blingClientSecret}>
                  Conectar Bling
                </Button>
              </form>
            )}
          </div>
          <div className="p-4 rounded-lg border border-border bg-muted/50">
            <div className="font-semibold text-sm">Mercado Livre</div>
            <p className="text-xs text-muted-foreground mt-1">Importa remessas Full e baixa etiquetas.</p>
            <Button variant="outline" size="sm" className="mt-3 w-full" disabled>
              Conectar ML
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
