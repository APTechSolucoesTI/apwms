import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer, Settings2, X } from 'lucide-react';
import { modeloEtiquetaSchema, type ModeloEtiqueta, type TipoEtiqueta } from '@wms/shared/schemas/etiqueta';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { meQuery } from '@/lib/auth';
import { baixarZpl, fixarDimensoesZpl, gerarEtiquetaZpl, imprimirNoNavegador, limitePaginasImpressao, medidasEtiqueta, renderizarEtiquetas, type ItemEtiqueta } from '@/lib/etiquetas';

export type FonteEtiqueta = ItemEtiqueta & { original?: string; quantidadeInicial?: number; quantidadeMaxima?: number };

export function EstudioEtiquetas({ tipo, itens, fechar }: { tipo: TipoEtiqueta; itens: FonteEtiqueta[]; fechar: () => void }) {
  const id = useId();
  const dialogo = useRef<HTMLDialogElement>(null);
  const [indice, setIndice] = useState(0);
  const [quantidades, setQuantidades] = useState(() => itens.map((item) => String(item.quantidadeInicial ?? 1)));
  const [edicao, setEdicao] = useState<ModeloEtiqueta>();
  const [mensagem, setMensagem] = useState('');
  const usuario = useQuery(meQuery);
  const chave = ['modelo-etiquetas', usuario.data?.empresa_id, tipo] as const;
  const caminho = '/etiquetas/modelos/' + tipo;
  const cache = useQueryClient();
  const modelo = useQuery({
    queryKey: chave, enabled: Boolean(usuario.data?.empresa_id),
    queryFn: ({ signal }) => api<ModeloEtiqueta>(caminho, { signal }),
  });
  const medidas = edicao ?? modelo.data;
  const formatoValido = modeloEtiquetaSchema.safeParse(medidas).success;
  const atual = itens[indice];
  const total = quantidades.reduce((soma, valor) => soma + Number(valor), 0);
  const loteValido = total <= limitePaginasImpressao && quantidades.every((n, posicao) =>
    Number.isInteger(Number(n)) && Number(n) > 0 && Number(n) <= (itens[posicao]?.quantidadeMaxima ?? limitePaginasImpressao));

  useEffect(() => {
    const elemento = dialogo.current;
    elemento?.showModal();
    return () => elemento?.close();
  }, []);

  function zplDoItem(item: FonteEtiqueta, formato: ModeloEtiqueta, quantidade: number) {
    if (tipo !== 'full') return gerarEtiquetaZpl(item, tipo, formato, quantidade);
    if (!item.original) throw new Error('A etiqueta oficial está indisponível.');
    return item.original.replace(/\^PQ\d+/, '^PQ' + quantidade);
  }

  const previa = useQuery({
    queryKey: ['imagem-etiqueta', chave, atual, medidas],
    enabled: !!atual && formatoValido,
    staleTime: 60_000,
    queryFn: async () => {
      const formato = medidas!;
      const zpl = zplDoItem(atual!, formato, 1);
      const dimensoes = medidasEtiqueta(zpl, formato);
      const [imagem] = await renderizarEtiquetas(fixarDimensoesZpl(zpl, formato), dimensoes);
      if (!imagem) throw new Error('A etiqueta está sem conteúdo para impressão.');
      return { imagem, dimensoes };
    },
  });

  const salvar = useMutation({
    mutationFn: (formato: ModeloEtiqueta) => api<ModeloEtiqueta>(caminho, { method: 'PUT', body: formato }),
    onSuccess: (formato) => { cache.setQueryData(chave, formato); setMensagem('Modelo salvo para esta empresa.'); },
  });
  const imprimir = useMutation({
    mutationFn: async (destino: 'navegador' | 'arquivo') => {
      if (!medidas || !formatoValido || !loteValido) throw new Error('Confira o modelo e a quantidade das etiquetas.');
      const blocos = itens.map((item, posicao) => zplDoItem(item, medidas, Number(quantidades[posicao])));
      if (destino === 'arquivo') {
        baixarZpl(blocos.join('\n'), `etiquetas-${tipo}.zpl`);
        return;
      }
      const dimensoes = medidasEtiqueta(blocos[0]!, medidas);
      if (blocos.some((bloco) => {
        const tamanho = medidasEtiqueta(bloco, medidas);
        return tamanho.largura_mm !== dimensoes.largura_mm || tamanho.altura_mm !== dimensoes.altura_mm;
      })) throw new Error('Este lote tem tamanhos diferentes. Imprima um tamanho de cada vez.');
      const imagens = await renderizarEtiquetas(blocos.map((bloco) => fixarDimensoesZpl(bloco, medidas)).join('\n'), dimensoes);
      await imprimirNoNavegador(imagens, dimensoes);
    },
  });

  const ocupada = imprimir.isPending || salvar.isPending;
  const falha = modelo.error ?? previa.error ?? imprimir.error ?? salvar.error;
  const alterarModelo = (alteracao: Partial<ModeloEtiqueta>) => {
    if (!medidas) return;
    setEdicao({ ...medidas, ...alteracao });
    setMensagem('');
    imprimir.reset();
  };

  return (
    <dialog ref={dialogo} aria-labelledby={id + '-titulo'} onCancel={(evento) => { evento.preventDefault(); if (!ocupada) fechar(); }}
      className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-3xl rounded-xl border bg-card p-0 text-card-foreground shadow-card backdrop:bg-foreground/35 dark:backdrop:bg-background/80">
      <header className="flex items-start justify-between gap-3 border-b p-4 sm:p-5">
        <div>
          <h2 id={id + '-titulo'} className="text-xl font-semibold">Imprimir etiquetas</h2>
          <p className="mt-1 text-sm text-muted-foreground">Confira a etiqueta e selecione a impressora na janela de impressão.</p>
        </div>
        <Button type="button" variant="ghost" size="icon" aria-label="Fechar impressão" onClick={fechar} disabled={ocupada}><X className="size-4" aria-hidden="true" /></Button>
      </header>
      <div className="space-y-4 p-4 sm:p-5">
        <div className="grid min-w-0 gap-4 sm:grid-cols-[1fr_12rem]">
          <figure className="grid min-h-40 min-w-0 place-content-center justify-items-center gap-2 rounded-lg border bg-muted p-4">
            {previa.data && <>
              <img src={'data:image/png;base64,' + previa.data.imagem.png} alt={'Prévia da etiqueta ' + atual?.codigo}
                className="block max-w-full border bg-white [image-rendering:pixelated]"
                style={{ width: Math.min(360, previa.data.dimensoes.largura_mm * 96 / 25.4), height: 'auto' }} />
              <figcaption className="text-xs text-muted-foreground">{previa.data.dimensoes.largura_mm} × {previa.data.dimensoes.altura_mm} mm · {previa.data.dimensoes.dpi} dpi</figcaption>
            </>}
            {((previa.isFetching && !previa.data) || modelo.isPending) && <p role="status" className="text-sm text-muted-foreground">Preparando prévia…</p>}
            {previa.isError && <p className="text-sm text-muted-foreground">Prévia indisponível</p>}
          </figure>
          <div className="min-w-0 space-y-3">
            {itens.length > 1 ? <label className="block space-y-1 text-sm font-medium">
              <span>Etiqueta em prévia</span>
              <select value={indice} onChange={(evento) => setIndice(Number(evento.target.value))} className="h-11 w-full rounded-md border bg-background px-2 text-sm" disabled={ocupada}>
                {itens.map((item, posicao) => <option key={item.id} value={posicao}>{item.codigo} · {quantidades[posicao] || 0} un.</option>)}
              </select>
            </label> : <p className="break-words font-mono text-sm font-semibold">{atual?.codigo}</p>}
            <div className="space-y-1">
              <Label htmlFor={id + '-quantidade'}>Quantidade {itens.length > 1 && 'desta etiqueta'}</Label>
              <Input id={id + '-quantidade'} type="number" inputMode="numeric" min={1} max={Math.min(atual?.quantidadeMaxima ?? limitePaginasImpressao, limitePaginasImpressao)} value={quantidades[indice] ?? ''} disabled={ocupada}
                onChange={(evento) => { const valor = evento.target.value; setQuantidades((lista) => lista.map((n, posicao) => posicao === indice ? valor : n)); imprimir.reset(); }} />
            </div>
            {itens.length > 1 && <p className="text-sm text-muted-foreground">{itens.length} itens no lote · {total} etiquetas</p>}
          </div>
        </div>
        {medidas && <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium"><Settings2 className="mr-2 inline size-4" aria-hidden="true" />Formato da etiqueta</summary>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-sm font-medium"><span>Largura (mm)</span><Input type="number" min={35} max={150} value={medidas.largura_mm || ''} disabled={ocupada} onChange={(evento) => alterarModelo({ largura_mm: Number(evento.target.value) })} /></label>
            <label className="space-y-1 text-sm font-medium"><span>Altura (mm)</span><Input type="number" min={20} max={150} value={medidas.altura_mm || ''} disabled={ocupada} onChange={(evento) => alterarModelo({ altura_mm: Number(evento.target.value) })} /></label>
            <label className="space-y-1 text-sm font-medium"><span>Resolução</span>
              <select value={medidas.dpi} onChange={(evento) => alterarModelo({ dpi: evento.target.value === '300' ? 300 : 203 })}
                disabled={ocupada} className="h-11 w-full rounded-md border bg-background px-2 text-sm"><option value={203}>203 dpi</option><option value={300}>300 dpi</option></select>
            </label>
            {tipo !== 'full' && <label className="space-y-1 text-sm font-medium sm:col-span-3"><span>Código de leitura</span>
              <select value={medidas.simbologia} disabled={ocupada} onChange={(evento) => alterarModelo({ simbologia: evento.target.value === 'code128' ? 'code128' : 'qr' })}
                className="h-11 w-full rounded-md border bg-background px-2 text-sm"><option value="qr">QR Code · leitor 2D</option><option value="code128">Code 128 · leitor 1D ou 2D</option></select>
              {medidas.simbologia === 'code128' && tipo === 'produto' && <span className="block text-xs text-muted-foreground">O Code 128 usa o SKU. Use QR Code quando o SKU pertence a mais de um produto.</span>}
            </label>}
          </div>
          {tipo === 'full' && <p className="mt-2 text-xs text-muted-foreground">Use a resolução em que o Mercado Livre gerou o ZPL. Se o arquivo declarar as dimensões, elas têm prioridade.</p>}
          {!formatoValido && <p role="alert" className="mt-2 text-sm text-danger-fg">Use largura de 35 a 150 mm e altura de 20 a 150 mm, em números inteiros.</p>}
          {usuario.data?.papel === 'admin' && <Button type="button" variant="outline" size="sm" className="mt-3" disabled={!edicao || !formatoValido || ocupada} onClick={() => salvar.mutate(medidas)}>{salvar.isPending ? 'Salvando…' : 'Salvar modelo da empresa'}</Button>}
          {mensagem && <p role="status" className="mt-2 text-sm text-success-fg">{mensagem}</p>}
        </details>}
        {!loteValido && <p role="alert" className="text-sm text-danger-fg">Confira as quantidades por item. O lote pode ter até 500 etiquetas.</p>}
        {falha && <p role="alert" className="text-sm text-danger-fg">{falha.message}</p>}
        <p className="text-xs text-muted-foreground">Na janela de impressão, use o tamanho da mídia, escala de 100% e sem margens ou cabeçalhos.</p>
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t p-4 sm:p-5">
        <Button type="button" variant="outline" onClick={() => imprimir.mutate('arquivo')}
          disabled={ocupada || !formatoValido || !loteValido}><Download className="size-4" aria-hidden="true" /> Baixar ZPL</Button>
        <Button type="button" onClick={() => imprimir.mutate('navegador')} disabled={ocupada || !previa.data || !loteValido}
          ><Printer className="size-4" aria-hidden="true" /> {imprimir.isPending ? 'Preparando…' : `Imprimir ${total} ${total === 1 ? 'etiqueta' : 'etiquetas'}`}</Button>
      </footer>
    </dialog>
  );
}
