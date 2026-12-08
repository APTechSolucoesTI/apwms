import { useRef, useState, type FormEvent } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Printer, Star } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { meQuery } from '@/lib/auth';
import { type FullPrint, type FullPrinter, printIsPending, printStatuses } from '@/lib/full-printing';

export const Route = createFileRoute('/_app/settings/impressoras')({
  component: FullPrintersSettings,
});

type PrinterUpdate =
  | { operation: 'create'; printer: Pick<FullPrinter, 'nome' | 'modo' | 'destino'> }
  | { operation: 'update'; id: string; patch: { padrao?: true; ativa?: boolean } }
  | { operation: 'key'; id: string }
  | { operation: 'test'; id: string };

function FullPrintersSettings() {
  const client = useQueryClient();
  const { data: me, error: authError } = useQuery(meQuery);
  const company = me?.empresa_id;
  const admin = me?.papel === 'admin';
  const key = ['full-printers', company] as const;
  const printers = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<FullPrinter[]>('/impressoras', { signal }),
    enabled: Boolean(company && admin),
  });
  const [name, setName] = useState('');
  const [mode, setMode] = useState<FullPrinter['modo']>('rede');
  const [destination, setDestination] = useState('');
  const [credential, setCredential] = useState<{ token: string; name: string } | null>(null);
  const [rotateId, setRotateId] = useState<string | null>(null);
  const [testId, setTestId] = useState<string | null>(null);
  const testOperation = useRef<{ id: string; operationId: string } | null>(null);
  const testsKey = ['full-printer-tests', company, testId] as const;
  const tests = useQuery({
    queryKey: testsKey,
    queryFn: ({ signal }) => api<FullPrint[]>('/impressoras/' + testId + '/testes', { signal }),
    enabled: Boolean(admin && testId),
    refetchInterval: (query) => query.state.data?.some((job) => printIsPending(job.status)) ? 4_000 : false,
  });

  const save = useMutation({
    mutationFn: (input: PrinterUpdate) => {
      if (input.operation === 'create') {
        return api<FullPrinter & { token: string }>('/impressoras', { method: 'POST', body: input.printer });
      }
      const route = '/impressoras/' + input.id;
      if (input.operation === 'update') return api<FullPrinter>(route, { method: 'PATCH', body: input.patch });
      if (input.operation === 'key') return api<{ id: string; token: string }>(route + '/chave', { method: 'POST' });
      if (testOperation.current?.id !== input.id) testOperation.current = { id: input.id, operationId: crypto.randomUUID() };
      return api<{ id: string }>(route + '/teste', { method: 'POST', body: { operacaoId: testOperation.current.operationId } });
    },
    onSuccess: (result, input) => {
      if ('token' in result && typeof result.token === 'string') {
        const name = input.operation === 'create' ? input.printer.nome : printers.data?.find(({ id }) => id === result.id)?.nome ?? 'Impressora';
        setCredential({ token: result.token, name });
        setRotateId(null);
      }
      if (input.operation === 'create') {
        setName('');
        setDestination('');
      }
      if (input.operation === 'test') {
        testOperation.current = null;
        setTestId(input.id);
        void client.invalidateQueries({ queryKey: ['full-printer-tests', company, input.id] });
        toast.success('Etiqueta de teste enviada à fila.');
      }
      void client.invalidateQueries({ queryKey: key });
    },
  });

  function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !destination.trim()) return;
    save.mutate({ operation: 'create', printer: { nome: name.trim(), modo: mode, destino: destination.trim() } });
  }

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-3xl font-bold tracking-tight">Impressoras</h1>
        <p className="mt-1 text-sm text-muted-foreground">Para imprimir em uma impressora instalada, use o botão de impressão em Produtos, Localizações ou Remessas Full. Cadastre uma impressora aqui se precisar enviar ZPL diretamente pela fila da empresa.</p>
      </header>
      {authError && <p className="text-sm text-danger-fg" role="alert">{authError.message}</p>}
      {!me && !authError && <p className="text-sm text-muted-foreground" role="status">Verificando seu acesso…</p>}
      {me && !admin && <p className="text-sm text-muted-foreground">Seu perfil pode imprimir etiquetas. O cadastro é restrito aos administradores da empresa.</p>}
      {admin && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Fila de impressão direta por ZPL</CardTitle>
              <CardDescription>Opcional. O agente Windows recebe os trabalhos da fila e envia o ZPL para a impressora.</CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild variant="outline">
                <a href="/agente-impressao.ps1" download><Download className="size-4" /> Baixar agente de impressão</a>
              </Button>
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-medium">Instalação no computador da impressora</summary>
                <p className="my-2 text-muted-foreground">Baixe o script deste WMS. No Windows PowerShell, execute um dos comandos dentro da pasta onde salvou o arquivo. Informe a chave quando solicitado.</p>
                <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">{'Rede (troque o IP)\n.\\agente-impressao.ps1 -Acao Configurar -Nome Zebra -Servidor ' + window.location.origin + ' -Modo rede -Destino 192.168.1.50 -AoEntrar\n\nUSB (troque o nome da fila)\n.\\agente-impressao.ps1 -Acao Configurar -Nome Zebra -Servidor ' + window.location.origin + ' -Modo windows -Destino "ZDesigner ZD421" -AoEntrar'}</pre>
              </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Nova impressora</CardTitle></CardHeader>
            <CardContent>
              <form onSubmit={create} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="printer-name">Nome</Label>
                  <Input id="printer-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
                </div>
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Conexão
                  <select className="h-11 rounded-md border border-input bg-background px-3 focus-visible:outline-focus sm:h-10" value={mode} onChange={(event) => {
                    setMode(event.target.value === 'windows' ? 'windows' : 'rede');
                    setDestination('');
                  }}>
                    <option value="rede">Rede TCP, porta 9100</option>
                    <option value="windows">Fila do Windows (USB)</option>
                  </select>
                </label>
                <div className="space-y-1.5">
                  <Label htmlFor="printer-destination">{mode === 'rede' ? 'Endereço IPv4 privado' : 'Nome da fila local'}</Label>
                  <Input id="printer-destination" value={destination} onChange={(event) => setDestination(event.target.value)} required maxLength={mode === 'rede' ? 15 : 180} />
                </div>
                <Button type="submit" disabled={save.isPending}><Printer className="size-4" /> Cadastrar impressora</Button>
              </form>
              {save.isPending && <p className="mt-3 text-sm text-muted-foreground" role="status">Salvando…</p>}
              {save.error && <p className="mt-3 text-sm text-danger-fg" role="alert">{save.error.message}</p>}
              {credential && (
                <section className="mt-4 rounded-md border border-border bg-muted p-3">
                  <h3 className="text-sm font-semibold">Chave do agente · {credential.name}</h3>
                  <p className="mt-1 text-xs text-muted-foreground">A chave aparece somente agora. Cole no agente Windows durante a instalação.</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <code aria-label="Chave do agente" className="break-all rounded-md bg-background p-2 font-mono text-xs">{credential.token}</code>
                    <Button variant="outline" size="sm" onClick={() => {
                      void navigator.clipboard.writeText(credential.token).then(() => toast.success('Chave copiada.'), () => toast.error('Não foi possível copiar a chave automaticamente.'));
                    }}><Copy className="size-4" /> Copiar chave</Button>
                    <Button variant="ghost" size="sm" onClick={() => setCredential(null)}>Ocultar</Button>
                  </div>
                </section>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Impressoras da empresa</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {printers.isPending && <p className="text-sm text-muted-foreground" role="status">Carregando impressoras…</p>}
              {printers.error && <p className="text-sm text-danger-fg" role="alert">{printers.error.message}</p>}
              {printers.data?.length === 0 && <p className="text-sm text-muted-foreground">Cadastre a primeira impressora para começar.</p>}
              {printers.data?.map((printer) => (
                <section key={printer.id} className="space-y-3 rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold">{printer.nome}</h3>
                      <p className="text-xs text-muted-foreground">{printer.modo === 'rede' ? printer.destino + ':9100' : printer.destino}</p>
                      <p className="text-xs text-muted-foreground">{printer.agente_visto_em ? 'Último contato ' + new Date(printer.agente_visto_em).toLocaleString('pt-BR') : 'Aguardando contato do agente'}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {printer.padrao && <Badge variant="info">Padrão</Badge>}
                      <Badge variant={printer.ativa ? 'success' : 'neutral'}>{printer.ativa ? 'Ativa' : 'Inativa'}</Badge>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {printer.ativa && <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ operation: 'test', id: printer.id })}>Imprimir teste</Button>}
                    {printer.ativa && !printer.padrao && <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ operation: 'update', id: printer.id, patch: { padrao: true } })}><Star className="size-4" /> Definir padrão</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setTestId(testId === printer.id ? null : printer.id)}>{testId === printer.id ? 'Ocultar testes' : 'Ver testes'}</Button>
                    <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => setRotateId(printer.id)}>Gerar nova chave</Button>
                    <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ operation: 'update', id: printer.id, patch: { ativa: !printer.ativa } })}>{printer.ativa ? 'Desativar' : 'Ativar'}</Button>
                  </div>
                  {rotateId === printer.id && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-2">
                      <p className="grow text-xs">A chave atual perderá acesso. Configure o agente com a nova chave.</p>
                      <Button size="sm" variant="outline" onClick={() => setRotateId(null)}>Cancelar</Button>
                      <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ operation: 'key', id: printer.id })}>Confirmar nova chave</Button>
                    </div>
                  )}
                  {testId === printer.id && (
                    <ul className="space-y-2 border-t border-border pt-3">
                      {tests.isPending && <li role="status" className="text-sm text-muted-foreground">Carregando testes…</li>}
                      {tests.error && <li role="alert" className="text-sm text-danger-fg">{tests.error.message}</li>}
                      {tests.data?.length === 0 && <li className="text-sm text-muted-foreground">Nenhum teste solicitado.</li>}
                      {tests.data?.map((test) => (
                        <li className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground" key={test.id}>
                          <span>{new Date(test.criado_em).toLocaleString('pt-BR')}</span>
                          <Badge variant={printStatuses[test.status].variant}>{printStatuses[test.status].label}</Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
