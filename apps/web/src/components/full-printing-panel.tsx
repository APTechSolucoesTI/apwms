import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { meQuery } from '@/lib/auth';
import { type FullPrint, type FullPrinter, printIsPending, printStatuses } from '@/lib/full-printing';
import { EstudioEtiquetas, type FonteEtiqueta } from '@/components/etiquetas/estudio-etiquetas';
import { limitePaginasImpressao } from '@/lib/etiquetas';

type LabelBlock = { index: number; sku: string; barcode: string; description: string; quantity: number; zpl: string };
type Labels = { blocks: LabelBlock[]; totalQuantity: number };
type PrintRequest = {
  impressoraId: string;
  selecao?: { index: number; quantity: number }[];
  trabalhoId?: string;
};

export function FullPrintingPanel({ remessaId }: { remessaId: string }) {
  const client = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const company = me?.empresa_id;
  const base = '/remessas-full/' + remessaId;
  const [verFila, setVerFila] = useState(false);
  const [loteLocal, setLoteLocal] = useState<FonteEtiqueta[]>();
  const labels = useQuery({
    queryKey: ['full-labels', company, remessaId],
    queryFn: ({ signal }) => api<Labels>(base + '/etiquetas', { signal }),
    enabled: Boolean(company),
  });
  const printers = useQuery({
    queryKey: ['full-printers', company],
    queryFn: ({ signal }) => api<FullPrinter[]>('/impressoras', { signal }),
    enabled: Boolean(company && verFila && labels.data?.blocks.length),
  });
  const historyKey = ['full-prints', company, remessaId] as const;
  const history = useQuery({
    queryKey: historyKey,
    queryFn: ({ signal }) => api<FullPrint[]>(base + '/impressoes', { signal }),
    enabled: Boolean(company && verFila && labels.data?.blocks.length),
    refetchInterval: (query) => query.state.data?.some((job) => printIsPending(job.status)) ? 4_000 : false,
  });
  const [selectedPrinter, setSelectedPrinter] = useState('');
  const [selection, setSelection] = useState<Record<number, string>>({});
  const [again, setAgain] = useState<FullPrint | null>(null);
  const pendingOperation = useRef<{ signature: string; id: string } | null>(null);
  const activePrinters = printers.data?.filter((printer) => printer.ativa) ?? [];
  const printerId = activePrinters.find((printer) => printer.id === selectedPrinter)?.id
    ?? activePrinters.find((printer) => printer.padrao)?.id ?? activePrinters[0]?.id ?? '';
  const blocks = labels.data?.blocks ?? [];
  const chosen = blocks.filter(({ index }) => selection[index] !== undefined);
  const choices = chosen.map(({ index }) => ({ index, quantity: Number(selection[index]) }));
  const choicesValid = choices.length > 0 && choices.every(({ quantity }, position) =>
    Number.isInteger(quantity) && quantity >= 1 && quantity <= (chosen[position]?.quantity ?? 0));
  const totalEscolhido = choices.reduce((soma, { quantity }) => soma + quantity, 0);

  function abrirImpressaoLocal(todas: boolean) {
    setLoteLocal((todas ? blocks : chosen).map((bloco) => ({
      id: String(bloco.index), codigo: bloco.sku, descricao: bloco.description, original: bloco.zpl,
      quantidadeInicial: todas ? bloco.quantity : Number(selection[bloco.index]), quantidadeMaxima: bloco.quantity,
    })));
  }

  const print = useMutation({
    mutationFn: ({ trabalhoId, ...request }: PrintRequest) => {
      const signature = JSON.stringify([company, remessaId, trabalhoId ?? null, request]);
      if (pendingOperation.current?.signature !== signature) pendingOperation.current = { signature, id: crypto.randomUUID() };
      const path = trabalhoId ? base + '/impressoes/' + trabalhoId + '/reimprimir' : base + '/impressoes';
      return api<{ id: string }>(path, { method: 'POST', body: { ...request, operacaoId: pendingOperation.current.id } });
    },
    onSuccess: () => {
      pendingOperation.current = null;
      setAgain(null);
      toast.success('Etiquetas enviadas à fila.');
      void client.invalidateQueries({ queryKey: historyKey });
    },
  });

  function setQuantity(index: number, value: string | undefined) {
    setSelection((previous) => {
      const next = { ...previous };
      if (value === undefined) delete next[index];
      else next[index] = value;
      return next;
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Etiquetas de produtos do Full</CardTitle>
        {labels.data && blocks.length > 0 && (
          <CardDescription>{labels.data.totalQuantity} etiquetas oficiais em {blocks.length} blocos</CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {(!company || labels.isPending) && <p role="status" className="text-sm text-muted-foreground">Carregando etiquetas…</p>}
        {labels.error && <p role="alert" className="text-sm text-danger-fg">{labels.error.message}</p>}
        {labels.data && blocks.length === 0 && <p className="text-sm text-muted-foreground">Esta remessa ainda não tem um arquivo de etiquetas oficiais.</p>}
        {blocks.length > 0 && (
          <>
            <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-end">
              <Button onClick={() => abrirImpressaoLocal(true)} disabled={(labels.data?.totalQuantity ?? 0) > limitePaginasImpressao}>
                <Printer className="size-4" aria-hidden="true" /> Visualizar todas para imprimir
              </Button>
              <Button variant="outline" onClick={() => abrirImpressaoLocal(false)} disabled={!choicesValid || totalEscolhido > limitePaginasImpressao}>
                Visualizar seleção{choicesValid ? ' (' + totalEscolhido + ')' : ''}
              </Button>
              <Button asChild variant="outline">
                <a href={'/api' + base + '/etiquetas/original'} download><Download className="size-4" /> Baixar ZPL original</a>
              </Button>
            </div>
            {(labels.data?.totalQuantity ?? 0) > limitePaginasImpressao && <p className="text-sm text-muted-foreground">Selecione até 500 etiquetas por impressão no navegador.</p>}
            {loteLocal && <EstudioEtiquetas tipo="full" itens={loteLocal} fechar={() => setLoteLocal(undefined)} />}
            <div className="rounded-md border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
                <h3 className="text-sm font-semibold">Etiquetas da remessa</h3>
                <Button variant="ghost" size="sm" onClick={() => setSelection(chosen.length === blocks.length ? {} : Object.fromEntries(blocks.map(({ index, quantity }) => [index, String(quantity)])))}>
                  {chosen.length === blocks.length ? 'Limpar seleção' : 'Selecionar todas'}
                </Button>
              </div>
              <ul className="max-h-96 divide-y divide-border overflow-y-auto">
                {blocks.map(({ index, sku, barcode, description, quantity }) => (
                  <li key={index} className="grid grid-cols-[1fr_auto] items-center gap-3 px-3 py-2.5">
                    <label className="flex min-w-0 items-center gap-3">
                      <input
                        type="checkbox"
                        checked={selection[index] !== undefined}
                        onChange={(event) => setQuantity(index, event.target.checked ? String(quantity) : undefined)}
                        aria-label={'Selecionar etiqueta ' + sku + ' ' + barcode}
                        className="size-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 break-words">
                        <span className="block text-sm font-medium">{description}</span>
                        <span className="font-mono text-xs text-muted-foreground">{sku} · {barcode}</span>
                      </span>
                    </label>
                    <div className="w-24 space-y-1.5">
                      <Label htmlFor={'print-qty-' + index} className="text-xs">Quantidade</Label>
                      <Input id={'print-qty-' + index} type="number" min={1} max={quantity} value={selection[index] ?? quantity} disabled={selection[index] === undefined} onChange={(event) => setQuantity(index, event.target.value)} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <details className="space-y-3 rounded-md border p-3" onToggle={(evento) => setVerFila(evento.currentTarget.open)}>
              <summary className="cursor-pointer text-sm font-medium">Impressão direta por ZPL e histórico da fila</summary>
              {verFila && <><div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1.5 text-sm font-medium">Impressora da fila
                  <select className="h-10 rounded-md border border-input bg-background px-3 focus-visible:outline-focus" value={printerId} onChange={(event) => setSelectedPrinter(event.target.value)} disabled={!activePrinters.length || print.isPending}>
                    {!activePrinters.length && <option value="">{printers.isPending ? 'Carregando…' : 'Sem impressora ativa'}</option>}
                    {activePrinters.map(({ id, nome, padrao }) => <option key={id} value={id}>{nome}{padrao ? ' (padrão)' : ''}</option>)}
                  </select>
                </label>
                <Button onClick={() => print.mutate({ impressoraId: printerId })} disabled={!printerId || print.isPending}>Enviar todas à fila</Button>
                <Button variant="outline" onClick={() => print.mutate({ impressoraId: printerId, selecao: choices })} disabled={!printerId || !choicesValid || print.isPending}>Enviar seleção à fila</Button>
              </div>
              {printers.error && <p role="alert" className="text-sm text-danger-fg">{printers.error.message}</p>}
              {printers.data && !activePrinters.length && <p className="text-sm text-muted-foreground">Cadastre uma impressora nas configurações para usar a fila de impressão direta.</p>}
              {print.error && <p role="alert" className="text-sm text-danger-fg">{print.error.message}</p>}
              {print.isPending && <p role="status" className="text-sm text-muted-foreground">Enfileirando impressão…</p>}
              <div>
                <h3 className="text-sm font-semibold">Histórico de impressão</h3>
                <p className="text-xs text-muted-foreground">O status Enviado indica aceitação dos dados. Confira o papel na impressora.</p>
              </div>
              {history.isPending && <p role="status" className="text-sm text-muted-foreground">Carregando histórico…</p>}
              {history.error && <p role="alert" className="text-sm text-danger-fg">{history.error.message}</p>}
              {history.data?.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma impressão solicitada.</p>}
              <ul className="space-y-2">
                {history.data?.map((job) => (
                  <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                    <div>
                      <p className="text-sm">{job.impressora} · {job.quantidade} etiquetas{job.reimpressao_de ? ' · Reimpressão' : ''}</p>
                      <p className="text-xs text-muted-foreground">{new Date(job.criado_em).toLocaleString('pt-BR')}{job.solicitante ? ' · ' + job.solicitante : ''}</p>
                      {job.erro && <p className="text-xs text-muted-foreground">{job.erro}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={printStatuses[job.status].variant}>{printStatuses[job.status].label}</Badge>
                      {!printIsPending(job.status) && (
                        <Button variant="ghost" size="sm" disabled={!printerId || print.isPending} onClick={() => setAgain(job)}>
                          <RotateCcw className="size-4" /> Reimprimir
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {again && (
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3" role="status">
                  <p className="grow text-sm">{again.status === 'indeterminado' ? 'Confira a saída anterior. ' : ''}Reimprimir {again.quantidade} etiquetas na impressora selecionada?</p>
                  <Button variant="outline" onClick={() => setAgain(null)} disabled={print.isPending}>Cancelar</Button>
                  <Button onClick={() => print.mutate({ impressoraId: printerId, trabalhoId: again.id })} disabled={!printerId || print.isPending}>Confirmar reimpressão</Button>
                </div>
              )}
              </>}
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}
