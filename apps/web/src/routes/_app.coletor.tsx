import { createFileRoute, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { WizardSeparacao } from '@/components/coletor/wizard-separacao';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';

export const Route = createFileRoute('/_app/coletor')({
  component: ColetorPage,
});

function ColetorPage() {
  const { data: remessas, isPending } = useQuery({
    queryKey: ['remessas-full'],
    queryFn: async () => api<{ items: any[]; total: number }>('/api/remessas-full?pageSize=50'),
  });
  const [remessaSelecionada, setRemessaSelecionada] = useState<string | null>(null);

  if (remessaSelecionada) {
    return <WizardSeparacao remessaId={remessaSelecionada} />;
  }

  if (isPending) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  const emSeparacao = remessas?.items.filter((r) => r.status_wms === 'separando' || r.status_wms === 'rascunho') ?? [];

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Coletor</h1>
        <p className="text-sm text-muted-foreground">Selecione a remessa Full para separar.</p>
      </div>

      {emSeparacao.length ? (
        <div className="space-y-2">
          {emSeparacao.map((r) => (
            <button
              key={r.id}
              onClick={() => setRemessaSelecionada(r.id)}
              className="w-full flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-accent active:bg-accent/70"
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{r.id_remessa_ml}</div>
                <div className="text-xs text-muted-foreground">
                  {new Date(r.criado_em).toLocaleString('pt-BR')}
                </div>
              </div>
              <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs font-medium">
                {r.qtd_itens_confirmados ?? 0} / {r.qtd_itens ?? 0}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <Card>
          <CardContent className="py-16 text-center text-muted-foreground">
            Nenhuma remessa disponível para separação.
          </CardContent>
        </Card>
      )}
    </div>
  );
}
