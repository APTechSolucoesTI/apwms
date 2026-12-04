import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Package, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type Envio = { nomeArquivo: string; dados: string; operacaoId: string };
type Previa = {
  envioExterno: string | null;
  totalQuantity: number;
  duplicidade: { id: string; id_remessa_ml: string } | null;
  itens: {
    sku: string;
    barcode: string;
    description: string;
    nome: string | null;
    foto: string | null;
    produtoId: string | null;
    quantity: number;
    disponivel: number | null;
    separado: number;
    conferido: number;
    locais: string[];
    status: string;
    problemas: string[];
  }[];
};

const rota = '/api/remessas-full/importacoes/zpl';

async function embalarArquivo(file: File): Promise<Envio> {
  if (!file.size || file.size > 512 * 1024) throw new Error('Escolha um TXT ou ZPL de até 512 KB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const partes = [];
  for (let start = 0; start < bytes.length; start += 8192) {
    partes.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  }
  return { nomeArquivo: file.name, dados: btoa(partes.join('')), operacaoId: crypto.randomUUID() };
}

export function FullImportWizard({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File>();
  const [envio, setEnvio] = useState<Envio>();
  const [duplicar, setDuplicar] = useState(false);
  const [motivo, setMotivo] = useState('');
  const navigate = useNavigate();
  const client = useQueryClient();
  const previa = useMutation({
    mutationFn: async (selecionado: File) => {
      const pacote = await embalarArquivo(selecionado);
      const resultado = await api<Previa>(rota + '/previa', { method: 'POST', body: pacote });
      return { pacote, resultado };
    },
    onSuccess: ({ pacote }) => setEnvio(pacote),
  });
  const confirmar = useMutation({
    mutationFn: (pacote: Envio) => api<{ id: string }>(rota + '/confirmar', {
      method: 'POST', body: { ...pacote, motivoDuplicidade: duplicar ? motivo.trim() : undefined },
    }),
    onSuccess: async ({ id }) => {
      await client.invalidateQueries({ queryKey: ['remessas-full'] });
      await navigate({ to: '/full/$id', params: { id } });
    },
  });
  const resultado = previa.data?.resultado;
  const divergencias = resultado?.itens.filter(i => i.problemas.length).length ?? 0;
  const ocupado = previa.isPending || confirmar.isPending;
  function analisar(event: FormEvent) {
    event.preventDefault();
    if (!file || ocupado) return;
    setDuplicar(false);
    setMotivo('');
    confirmar.reset();
    previa.mutate(file);
  }

  return (
    <Card aria-labelledby="full-import-title">
      <CardHeader className="flex flex-row items-start justify-between gap-3 border-b">
        <div>
          <CardTitle id="full-import-title">Importar etiquetas do Mercado Livre</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">Selecione o arquivo de etiquetas de produto em TXT ou ZPL gerado pelo Full.</p>
        </div>
        <Button type="button" size="icon" variant="ghost" aria-label="Fechar importação" disabled={ocupado} onClick={onClose}><X className="size-4" /></Button>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">
        <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={analisar}>
          <div className="min-w-0 flex-1 space-y-2 sm:max-w-md">
            <Label htmlFor="zpl-arquivo">Arquivo de etiquetas</Label>
            <Input id="zpl-arquivo" type="file" accept=".txt,.zpl,text/plain" disabled={ocupado} onChange={(e) => {
              setFile(e.target.files?.[0]); setEnvio(undefined); previa.reset(); confirmar.reset();
            }} />
          </div>
          <Button type="submit" variant={resultado ? 'outline' : 'default'} disabled={!file || ocupado}>
            <FileUp className="size-4" aria-hidden="true" /> {previa.isPending ? 'Analisando…' : resultado ? 'Reanalisar arquivo' : 'Analisar arquivo'}
          </Button>
        </form>
        {(previa.error || confirmar.error) && <p role="alert" className="rounded-md bg-danger-bg p-3 text-sm text-danger-fg">{(previa.error || confirmar.error)?.message}</p>}
        {resultado && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
              {resultado.envioExterno && <span className="font-semibold">Envio {resultado.envioExterno}</span>}
              <Badge variant="outline">{resultado.itens.length} linhas</Badge>
              <Badge variant="outline">{resultado.totalQuantity} etiquetas</Badge>
              {divergencias > 0 && <Badge variant="danger">{divergencias} com divergência</Badge>}
            </div>
            {resultado.duplicidade && (
              <div className="space-y-3 rounded-md border border-warning/30 bg-warning-bg p-3 text-sm text-warning-fg">
                <p>Este arquivo ou envio já consta na <Link className="font-semibold underline" to="/full/$id" params={{ id: resultado.duplicidade.id }}>remessa {resultado.duplicidade.id_remessa_ml}</Link>.</p>
                <label className="flex items-center gap-2"><input type="checkbox" checked={duplicar} onChange={e => setDuplicar(e.target.checked)} /> Confirmo que preciso criar outra remessa</label>
                {duplicar && <div className="space-y-2"><Label htmlFor="motivo-duplicacao">Motivo da nova importação</Label><Input id="motivo-duplicacao" value={motivo} onChange={e => setMotivo(e.target.value)} maxLength={500} /></div>}
              </div>
            )}
            <ul className="max-h-[52vh] space-y-2 overflow-y-auto rounded-md md:hidden" aria-label="Itens analisados">
              {resultado.itens.map(item => (
                <li key={JSON.stringify([item.sku, item.barcode])} className="space-y-2 rounded-md border p-3">
                  <ProdutoPrevia item={item} />
                  <div className="break-words text-xs"><span className="font-mono">{item.barcode}</span> · {item.description}</div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                    <div><dt className="text-muted-foreground">Solicitado / disponível</dt><dd className="font-medium tabular-nums">{item.quantity} / {item.disponivel ?? 'A validar'}</dd></div>
                    <div><dt className="text-muted-foreground">Separado / conferido</dt><dd className="font-medium tabular-nums">{item.separado} / {item.conferido}</dd></div>
                    <div className="col-span-2"><dt className="text-muted-foreground">Localização</dt><dd>{item.locais.join(' · ') || '—'}</dd></div>
                  </dl>
                  <SituacaoPrevia item={item} />
                </li>
              ))}
            </ul>
            <div className="hidden max-h-[52vh] overflow-auto rounded-md border md:block">
              <table className="data-table min-w-[760px]">
                <thead><tr><th scope="col">Produto</th><th scope="col">Etiqueta Mercado Livre</th><th scope="col" className="text-right">Solicitado</th><th scope="col" className="text-right">Disponível</th><th scope="col" className="text-right">Separado / conferido</th><th scope="col">Localização</th><th scope="col">Situação</th></tr></thead>
                <tbody>{resultado.itens.map(item => (
                  <tr key={JSON.stringify([item.sku, item.barcode])}>
                    <td><ProdutoPrevia item={item} /></td>
                    <td><span className="font-mono text-xs">{item.barcode}</span><p className="max-w-64 text-xs text-muted-foreground">{item.description}</p></td>
                    <td className="text-right tabular-nums">{item.quantity}</td>
                    <td className="text-right tabular-nums">{item.disponivel ?? 'A validar'}</td>
                    <td className="text-right tabular-nums">{item.separado} / {item.conferido}</td>
                    <td>{item.locais.join(' · ') || '—'}</td>
                    <td><SituacaoPrevia item={item} /></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">{divergencias ? 'Corrija as divergências e reanalise o arquivo.' : 'A remessa ficará disponível para separação no coletor.'}</p>
              <Button type="button" disabled={ocupado || !envio || divergencias > 0 || !!resultado.duplicidade && (!duplicar || motivo.trim().length < 8)} onClick={() => { if (envio) confirmar.mutate(envio); }}>
                {confirmar.isPending ? 'Criando…' : 'Confirmar remessa'}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ProdutoPrevia({ item }: { item: Previa['itens'][number] }) {
  return <div className="flex min-w-0 items-center gap-2">
    {item.foto ? <img src={item.foto} alt="" loading="lazy" className="size-10 shrink-0 rounded-md border object-contain" /> : <Package className="size-8 shrink-0 text-muted-foreground" aria-hidden="true" />}
    <div className="min-w-0 break-words"><p className="max-w-56 text-sm font-semibold">{item.nome ?? 'Sem vínculo no catálogo'}</p><span className="font-mono text-xs">{item.sku}</span></div>
  </div>;
}

function SituacaoPrevia({ item }: { item: Previa['itens'][number] }) {
  if (!item.problemas.length) return <Badge variant="success">Pronto</Badge>;
  return <div className="space-y-1">
    <ul className="list-disc space-y-1 pl-4 text-xs text-danger-fg">{item.problemas.map(problema => <li key={problema}>{problema}</li>)}</ul>
    {item.produtoId && <Link to="/produtos/$id" params={{ id: item.produtoId }} className="text-xs font-semibold text-primary-strong underline" target="_blank" rel="noopener">Revisar produto</Link>}
  </div>;
}
