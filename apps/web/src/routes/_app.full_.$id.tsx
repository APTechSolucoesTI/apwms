import { createFileRoute, Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';

export const Route = createFileRoute('/_app/full_/$id')({
  component: FullDetalhePage,
});

function FullDetalhePage() {
  const { id } = useParams({ from: '/_app/full_/$id' });
  const queryClient = useQueryClient();
  const [nfNumero, setNfNumero] = useState('');
  const [erro, setErro] = useState<string | null>(null);

  const { data, isPending } = useQuery({
    queryKey: ['remessa', id],
    queryFn: async () => api<any>(`/api/remessas-full/${id}`),
  });

  const invalidar = () => queryClient.invalidateQueries({ queryKey: ['remessa', id] });

  const baixarEtiquetas = useMutation({
    mutationFn: async () => api(`/api/remessas-full/${id}/baixar-etiquetas`, { method: 'POST' }),
    onSuccess: () => setErro(null),
    onError: (e: any) => setErro(e?.message ?? 'Não foi possível baixar as etiquetas.'),
  });

  const conferirFinal = useMutation({
    mutationFn: async () =>
      api(`/api/separacao/remessa/${id}/conferir-final`, {
        method: 'POST',
        body: { nf_numero: nfNumero.trim() || undefined },
      }),
    onSuccess: () => {
      setErro(null);
      invalidar();
    },
    onError: (e: any) => setErro(e?.message ?? 'A conferência final falhou.'),
  });

  const concluir = useMutation({
    mutationFn: async () => api(`/api/separacao/remessa/${id}/concluir`, { method: 'POST' }),
    onSuccess: () => {
      setErro(null);
      invalidar();
    },
    onError: (e: any) => setErro(e?.message ?? 'Não foi possível concluir a remessa.'),
  });

  if (isPending) return <div className="py-20 text-center">Carregando…</div>;
  if (!data) return <div className="py-20 text-center">Remessa não encontrada.</div>;

  const { remessa, itens, volumes } = data;
  const pendentes = (itens ?? []).filter(
    (i: any) => Number(i.qtd_coletada ?? 0) < Number(i.qtd_confirmada ?? 0) || i.status_item === 'erro',
  ).length;
  const emSeparacao = remessa.status_wms === 'rascunho' || remessa.status_wms === 'separando';
  const conferida = remessa.status_wms === 'conferido';
  const concluida = remessa.status_wms === 'concluido';

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Link to="/full">
          <Button variant="outline" size="sm">← Voltar</Button>
        </Link>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => baixarEtiquetas.mutate()}
            disabled={baixarEtiquetas.isPending}
          >
            {baixarEtiquetas.isPending ? 'Baixando…' : 'Baixar etiquetas'}
          </Button>
          {emSeparacao && (
            <Button onClick={() => window.location.replace('/coletor')}>
              Separar no coletor
            </Button>
          )}
          {conferida && (
            <Button
              onClick={() => concluir.mutate()}
              disabled={concluir.isPending || !remessa.nf_numero}
            >
              {concluir.isPending ? 'Concluindo…' : 'Concluir remessa'}
            </Button>
          )}
        </div>
      </div>

      {erro && (
        <div className="rounded-lg border border-danger/40 bg-danger-bg px-4 py-3 text-sm text-danger-fg">
          {erro}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <Card className="md:col-span-3">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {remessa.id_remessa_ml}
              <StatusBadge status={remessa.status_wms} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Destino CD</dt>
                <dd>{remessa.destino_cd || '—'}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Agendamento</dt>
                <dd>{remessa.data_agendamento_cd ? new Date(remessa.data_agendamento_cd).toLocaleString('pt-BR') : '—'}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">NF</dt>
                <dd>{remessa.nf_numero || '—'}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Etiquetas baixadas</dt>
                <dd>{remessa.etiquetas_baixadas_em ? new Date(remessa.etiquetas_baixadas_em).toLocaleString('pt-BR') : '—'}</dd>
              </div>
            </dl>

            {emSeparacao && (
              <div className="mt-4 space-y-3 rounded-lg border border-border p-4">
                <div className="text-sm font-semibold">Conferência final</div>
                <p className="text-xs text-muted-foreground">
                  {pendentes > 0
                    ? `Faltam ${pendentes} item(ns) para conferir antes de liberar a remessa.`
                    : 'Todos os itens conferem com a lista do Mercado Livre. Registre a NF para liberar.'}
                </p>
                <div className="space-y-1">
                  <Label htmlFor="nf_numero">Número da NF do Mercado Livre</Label>
                  <Input
                    id="nf_numero"
                    value={nfNumero}
                    onChange={(e) => setNfNumero(e.target.value)}
                    placeholder="Ex.: 000123456"
                    disabled={pendentes > 0}
                  />
                </div>
                <Button
                  onClick={() => conferirFinal.mutate()}
                  disabled={conferirFinal.isPending || pendentes > 0 || !nfNumero.trim()}
                >
                  {conferirFinal.isPending ? 'Conferindo…' : 'Conferir e liberar para envio'}
                </Button>
              </div>
            )}

            {conferida && !remessa.nf_numero && (
              <div className="mt-4 rounded-lg border border-warning/40 bg-warning-bg px-4 py-3 text-sm text-warning-fg">
                A NF do Mercado Livre não foi registrada. Sem ela a remessa não pode ser concluída.
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="md:col-span-1">
          <CardHeader>
            <CardTitle>Progresso</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {(itens ?? []).map((item: any) => (
                <div key={item.id} className="flex items-center justify-between gap-3">
                  <div className="flex-1">
                    <div className="text-xs font-medium">{item.sku || item.titulo || 'Item'}</div>
                    <div className="text-xs text-muted-foreground">{item.bin || 'sem bin'}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs">{Number(item.qtd_coletada ?? 0)} / {Number(item.qtd_confirmada ?? 0)}</div>
                    <Badge variant={item.status_item === 'conferido' ? 'success' : item.status_item === 'erro' ? 'danger' : 'neutral'}>{item.status_item}</Badge>
                  </div>
                </div>
              ))}
              {concluida && (
                <div className="pt-2 text-xs text-muted-foreground">
                  Remessa concluída — estoque baixado no Bling.
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Itens da remessa</CardTitle>
        </CardHeader>
        <CardContent>
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border">
                <th className="pb-3">SKU</th>
                <th className="pb-3">Título</th>
                <th className="pb-3 text-center">Solicitado</th>
                <th className="pb-3 text-center">Confirmado</th>
                <th className="pb-3 text-center">Coletado</th>
                <th className="pb-3">Bin</th>
                <th className="pb-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody>
              {(itens ?? []).map((item: any) => (
                <tr key={item.id} className="border-b border-border hover:bg-muted/50">
                  <td className="py-2 font-mono text-xs">{item.sku}</td>
                  <td className="py-2">{item.titulo}</td>
                  <td className="py-2 text-center">{Number(item.qtd_solicitada ?? 0)}</td>
                  <td className="py-2 text-center">{Number(item.qtd_confirmada ?? 0)}</td>
                  <td className="py-2 text-center">{Number(item.qtd_coletada ?? 0)}</td>
                  <td className="py-2 font-mono text-xs">{item.bin || '—'}</td>
                  <td className="py-2 text-center"><Badge variant="outline">{item.status_item}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {volumes?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Volumes / Caixas master</CardTitle>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b border-border">
                  <th className="pb-3">Volume</th>
                  <th className="pb-3 text-right">Etiqueta</th>
                  <th className="pb-3 text-right">Impresso em</th>
                </tr>
              </thead>
              <tbody>
                {volumes.map((v: any) => (
                  <tr key={v.id} className="border-b border-border">
                    <td className="py-2 font-mono text-xs">{v.numero_volume}</td>
                    <td className="py-2 text-right">
                      {v.etiqueta_url ? (
                        <a
                          href={v.etiqueta_url}
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-4"
                        >
                          Abrir etiqueta
                        </a>
                      ) : (
                        'Pendente'
                      )}
                    </td>
                    <td className="py-2 text-right text-xs">{v.impresso_em ? new Date(v.impresso_em).toLocaleString('pt-BR') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
