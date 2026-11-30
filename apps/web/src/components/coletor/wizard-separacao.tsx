import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, X, Package, AlertTriangle, Ruler, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';

export type ItemSeparacao = {
  id: string;
  sku: string | null;
  mlb_id: string | null;
  titulo: string | null;
  ean: string | null;
  qtd_solicitada: number;
  qtd_confirmada: number;
  qtd_coletada: number;
  bin: string | null;
  status_item: string;
  imagem_url?: string | null;
  /** Formato do produto no Bling: S simples, V variação, E composição. */
  formato?: string | null;
  /** Modo de separação configurado: unidade, kit ou medida. */
  modo_separacao?: 'unidade' | 'kit' | 'medida' | null;
  /** Orientação exibida no coletor para produtos por medida. */
  orientacao_medida?: string | null;
  /** Componentes do kit, quando aplicável. */
  componentes?: { id: string; sku: string | null; nome: string | null; quantidade: number; conferido: boolean }[];
};

/**
 * Wizard de separação do coletor.
 *
 * Regras:
 * - Item simples: um toque em "Conferiu" avança a quantidade.
 * - Kit: apita a caixa do kit e exige conferir cada componente.
 * - Produto por medida (mangueira): campo livre de metros + justificativa.
 * - "Voltar" desfaz o último passo sem cancelar a remessa.
 */
export function WizardSeparacao({ remessaId }: { remessaId: string }) {
  const queryClient = useQueryClient();
  const { data: itens, isPending } = useQuery({
    queryKey: ['separacao-itens', remessaId],
    queryFn: async () =>
      api<{ itens: ItemSeparacao[] }>(`/api/separacao/remessa/${remessaId}/itens`),
  });

  const [indice, setIndice] = useState(0);
  const [metros, setMetros] = useState('');
  const [justificativa, setJustificativa] = useState('');
  const [historico, setHistorico] = useState<{ itemId: string; qtdAnterior: number; indice: number }[]>([]);

  const conferir = useMutation({
    mutationFn: async (payload: { itemId: string; ok: boolean; qtdColetada?: number }) => {
      return api(`/api/separacao/item/${payload.itemId}/conferir`, {
        method: 'POST',
        body: { ok: payload.ok, qtd_coletada: payload.qtdColetada },
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['separacao-itens', remessaId] }),
  });

  const voltar = useMutation({
    mutationFn: async (payload: { itemId: string; qtdColetada: number }) => {
      return api(`/api/separacao/item/${payload.itemId}/voltar`, {
        method: 'POST',
        body: { qtd_coletada: payload.qtdColetada },
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['separacao-itens', remessaId] }),
  });

  if (isPending) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  const lista = itens?.itens ?? [];
  if (!lista.length) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-2 text-muted-foreground">
        <Package className="size-10" aria-hidden="true" />
        <p>Nenhum item para separar nesta remessa.</p>
      </div>
    );
  }

  const item = lista[indice] ?? lista[0]!;
  const totalConfirmado = lista.reduce((soma, i) => soma + Number(i.qtd_confirmada ?? 0), 0);
  const totalColetado = lista.reduce((soma, i) => soma + Number(i.qtd_coletada ?? 0), 0);
  const progresso = totalConfirmado ? Math.round((totalColetado / totalConfirmado) * 100) : 0;
  const concluidos = lista.filter((i) => i.status_item === 'conferido').length;

  function avancar() {
    setIndice((atual) => (atual + 1) % lista.length);
  }

  function registrarHistorico(qtdAnterior: number) {
    setHistorico((h) => [...h, { itemId: item.id, qtdAnterior, indice }]);
  }

  function desfazer() {
    const ultimo = historico[historico.length - 1];
    if (!ultimo) return;
    voltar.mutate({ itemId: ultimo.itemId, qtdColetada: ultimo.qtdAnterior });
    setHistorico((h) => h.slice(0, -1));
    // Volta o operador para o item desfeito: sem isso ele continua no item
    // seguinte e não vê que o anterior voltou a pendente.
    if (ultimo.indice !== undefined) setIndice(ultimo.indice);
  }

  const kit = item.modo_separacao === 'kit' && item.componentes?.length;
  const medida = item.modo_separacao === 'medida';

  return (
    <div className="mx-auto flex min-h-[100dvh] max-w-2xl flex-col gap-4 p-4 pb-24">
      <header className="flex items-center gap-3">
        <Button variant="ghost" size="icon" aria-label="Voltar" onClick={() => window.history.back()}>
          <ArrowLeft className="size-5" aria-hidden="true" />
        </Button>
        <div className="flex-1">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Item {indice + 1} de {lista.length}
            </span>
            <span>{concluidos} concluídos</span>
          </div>
          <Progress value={progresso} className="mt-1 h-1.5" />
        </div>
      </header>

      <Card className="overflow-hidden">
        {item.imagem_url && (
          <div className="aspect-square w-full bg-muted">
            <img src={item.imagem_url} alt={item.titulo ?? item.sku ?? 'Produto'} className="size-full object-contain" />
          </div>
        )}
        <CardContent className="space-y-4 p-5">
          <div>
            <h1 className="text-xl font-semibold leading-tight">{item.titulo ?? 'Item sem título'}</h1>
            <div className="mt-2 flex flex-wrap gap-2">
              {item.sku && <Badge variant="outline" className="font-mono">{item.sku}</Badge>}
              {item.mlb_id && <Badge variant="outline" className="font-mono">{item.mlb_id}</Badge>}
              {item.ean && <Badge variant="outline" className="font-mono">{item.ean}</Badge>}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 rounded-lg bg-muted/60 p-3 text-center">
            <div>
              <div className="text-xs text-muted-foreground">Bin</div>
              <div className="font-mono text-sm font-semibold">{item.bin || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Solicitado</div>
              <div className="text-sm font-semibold">{Number(item.qtd_solicitada ?? 0)}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Coletado</div>
              <div className="text-sm font-semibold">
                {Number(item.qtd_coletada ?? 0)} / {Number(item.qtd_confirmada ?? 0)}
              </div>
            </div>
          </div>

          {kit && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Package className="size-4" aria-hidden="true" />
                Kit — confira cada componente
              </div>
              {item.componentes?.map((componente) => (
                <div
                  key={componente.id}
                  className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${
                    componente.conferido ? 'bg-success-bg text-success-fg' : 'bg-muted'
                  }`}
                >
                  <span className="font-mono text-xs">{componente.sku ?? componente.nome}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-xs">×{componente.quantidade}</span>
                    {componente.conferido && <Check className="size-4" aria-hidden="true" />}
                  </span>
                </div>
              ))}
            </div>
          )}

          {medida && (
            <div className="space-y-3 rounded-lg border border-warning/40 bg-warning-bg p-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-warning-fg">
                <Ruler className="size-4" aria-hidden="true" />
                Produto por medida — informe a metragem
              </div>
              {item.orientacao_medida && (
                <p className="text-xs text-warning-fg">{item.orientacao_medida}</p>
              )}
              <div className="space-y-1">
                <Label htmlFor="metros">Metros necessários</Label>
                <Input
                  id="metros"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.1"
                  value={metros}
                  onChange={(e) => setMetros(e.target.value)}
                  placeholder="Ex.: 12,5"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="justificativa">Como e por que</Label>
                <Input
                  id="justificativa"
                  value={justificativa}
                  onChange={(e) => setJustificativa(e.target.value)}
                  placeholder="Ex.: corte da peça para o pedido X"
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {item.status_item === 'erro' && (
        <div className="flex items-start gap-2 rounded-lg bg-danger-bg p-3 text-sm text-danger-fg">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div>
            <div className="font-semibold">Etiqueta errada neste item.</div>
            <p className="text-xs">Confira o código de barras no produto antes de confirmar novamente.</p>
          </div>
        </div>
      )}

      <div className="fixed inset-x-0 bottom-0 border-t border-border bg-card/95 p-4 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center gap-3">
          <Button variant="outline" size="lg" onClick={desfazer} disabled={!historico.length} className="h-14 px-5">
            <ArrowLeft className="size-5" aria-hidden="true" />
            Voltar
          </Button>
          <Button
            size="lg"
            variant="outline"
            className="h-14 flex-1 border-danger/40 text-danger hover:bg-danger-bg"
            onClick={() => {
              registrarHistorico(Number(item.qtd_coletada ?? 0));
              conferir.mutate({ itemId: item.id, ok: false });
            }}
          >
            <X className="size-5" aria-hidden="true" />
            Errou
          </Button>
          <Button
            size="lg"
            className="h-14 flex-1 bg-success text-white hover:bg-success/90"
            onClick={() => {
              registrarHistorico(Number(item.qtd_coletada ?? 0));
              const extra = medida && metros ? Number(metros) : undefined;
              conferir.mutate(
                { itemId: item.id, ok: true, qtdColetada: extra },
                { onSuccess: () => { setMetros(''); setJustificativa(''); avancar(); } },
              );
            }}
          >
            <Check className="size-5" aria-hidden="true" />
            Conferiu
          </Button>
        </div>
      </div>
    </div>
  );
}
