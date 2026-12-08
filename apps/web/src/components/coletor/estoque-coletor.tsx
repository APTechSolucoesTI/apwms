import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, ArrowRight, ArrowRightLeft, Barcode, Check, CircleAlert, ClipboardList,
  LockKeyhole, MapPin, PackageCheck, PackageOpen, ScanLine, Warehouse,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { api, ApiError } from '@/lib/api';
import { ConfirmacaoColetor } from './confirmacao-coletor';
import { CarregandoColetor, EstadoColetor } from './estado-coletor';
import {
  lerQuantidadeOperacao, proximaLeituraOperacao, rotaOperacoesEstoque, tiposOperacaoEstoque,
  type OperacaoEstoque, type TipoOperacaoEstoque,
} from './operacao-estoque';
import { PrepararOperacaoEstoque } from './preparar-operacao-estoque';
import { iniciarAudioLeitura, tocarLeitura } from './som-leitura';

const operacoes = Object.keys(tiposOperacaoEstoque) as TipoOperacaoEstoque[];
const icones = { recebimento: PackageOpen, armazenagem: Warehouse, movimentacao: ArrowRightLeft, inventario: ClipboardList };
const rotuloQuantidade = {
  recebimento: 'Quantidade recebida',
  armazenagem: 'Quantidade armazenada',
  movimentacao: 'Quantidade movimentada',
  inventario: 'Quantidade contada',
};
const dataHora = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });

function FalhaOperacao({ error, tentar }: { error: Error; tentar: () => void }) {
  const acesso = error instanceof ApiError && [401, 403].includes(error.status);
  const ausente = error instanceof ApiError && error.status === 404;
  return <EstadoColetor erro icon={acesso ? LockKeyhole : CircleAlert}
    titulo={acesso ? 'Acesso restrito' : ausente ? 'Operação não encontrada' : 'Não foi possível carregar o estoque'}
    descricao={acesso ? 'Solicite acesso às operações de estoque ao responsável.' : ausente ? 'Volte à lista para abrir outra operação.' : 'Verifique a conexão e tente novamente.'}>
    {!acesso && !ausente && <Button variant="outline" onClick={tentar}>Tentar novamente</Button>}
  </EstadoColetor>;
}

export function FilaEstoqueColetor({ empresaId, produtoId, abrir }: { empresaId: string; produtoId?: string; abrir: (id: string) => void }) {
  const [preparar, setPreparar] = useState<TipoOperacaoEstoque | null>(null);
  const fila = useQuery({
    queryKey: ['coletor-estoque', empresaId, 'lista'],
    queryFn: ({ signal }) => api<{ operacoes: OperacaoEstoque[] }>(rotaOperacoesEstoque, { signal }),
    retry: false,
  });

  if (fila.isPending) return <CarregandoColetor mensagem="Carregando operações de estoque…" />;
  if (fila.isError && (!fila.data || fila.error instanceof ApiError && [401, 403].includes(fila.error.status))) {
    return <FalhaOperacao error={fila.error} tentar={() => void fila.refetch()} />;
  }
  if (preparar) return <PrepararOperacaoEstoque key={preparar} tipo={preparar} empresaId={empresaId}
    produtoId={produtoId} voltar={() => setPreparar(null)} abrir={abrir} />;

  const historico = [...(fila.data?.operacoes ?? [])]
    .sort((a, b) => Number(b.status === 'aberta') - Number(a.status === 'aberta') || b.criadoEm.localeCompare(a.criadoEm));
  const rotulos = { aberta: 'Em andamento', concluida: 'Concluída', cancelada: 'Cancelada' } as const;
  return (
    <div className="space-y-5">
      <section aria-labelledby="coletor-nova-operacao" className="space-y-2.5">
        <h2 id="coletor-nova-operacao" className="text-xl font-semibold">Nova operação</h2>
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          {operacoes.map((tipo) => {
            const Icone = icones[tipo];
            return (
              <Button key={tipo} variant="outline" className="min-h-20 w-full flex-col gap-2 px-2 py-2.5" onClick={() => {
                iniciarAudioLeitura();
                setPreparar(tipo);
              }}>
                <Icone className="size-5 text-primary-strong" aria-hidden="true" /> {tiposOperacaoEstoque[tipo].rotulo}
              </Button>
            );
          })}
        </div>
      </section>
      <section aria-labelledby="coletor-minhas-operacoes" className="space-y-2.5">
        <h2 id="coletor-minhas-operacoes" className="text-xl font-semibold">Minhas operações</h2>
        {fila.isError && <div className="flex flex-wrap items-center gap-2 text-sm text-danger-fg" role="alert">
          Não foi possível atualizar a lista. <Button variant="outline" size="sm" onClick={() => void fila.refetch()}>Tentar novamente</Button>
        </div>}
        {!historico.length ? <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">As operações iniciadas no coletor aparecem aqui.</p> :
          <ul className="grid gap-2.5 sm:grid-cols-2">
            {historico.map((op) => <li key={op.id} className="min-w-0">
              <button type="button" onClick={() => abrir(op.id)}
                className="flex min-h-20 w-full items-center gap-3 rounded-lg border bg-card p-3 text-left shadow-card hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
                <span className="min-w-0 flex-1 space-y-1.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold">{tiposOperacaoEstoque[op.tipo].rotulo}</span>
                    <Badge variant={op.status === 'aberta' ? 'info' : op.status === 'concluida' ? 'success' : 'neutral'}>{rotulos[op.status]}</Badge>
                  </span>
                  <span className="block break-words text-sm">{op.produto.nome} <span className="font-mono text-xs">{op.produto.codigo}</span></span>
                  <time className="block text-xs text-muted-foreground" dateTime={op.criadoEm}>{dataHora.format(new Date(op.criadoEm))}</time>
                </span>
                <ArrowRight className="size-4 shrink-0 text-primary-strong" aria-hidden="true" />
              </button>
            </li>)}
          </ul>}
      </section>
    </div>
  );
}

type Acao = { tipo: 'leituras'; etapa: number; codigo: string } | { tipo: 'concluir'; quantidade: number } | { tipo: 'cancelar' };
type Feedback = { ok: boolean; texto: string; revisar?: boolean };

export function OperacaoEstoqueColetor({ id, empresaId, voltar }: { id: string; empresaId: string; voltar: () => void }) {
  const queryClient = useQueryClient();
  const chaveOperacao = ['coletor-estoque', empresaId, id];
  const caminho = `${rotaOperacoesEstoque}/${id}`;
  const consulta = useQuery({
    queryKey: chaveOperacao,
    queryFn: ({ signal }) => api<{ operacao: OperacaoEstoque }>(caminho, { signal }),
    retry: false,
  });
  const op = consulta.data?.operacao;
  const aberta = op?.status === 'aberta';
  const etapa = op && aberta ? proximaLeituraOperacao(op) : null;
  const numeroEtapa = etapa?.numero;
  const modo = op?.produto.modoSeparacao ?? 'unidade';
  const leitor = useRef<HTMLInputElement>(null);
  const campoQuantidade = useRef<HTMLInputElement>(null);
  const enviando = useRef(false);
  const [quantidade, setQuantidade] = useState('');
  const [cancelar, setCancelar] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const valorQuantidade = op ? lerQuantidadeOperacao(quantidade, op.tipo, modo) : null;

  useEffect(() => {
    if (!aberta || cancelar) return;
    (numeroEtapa === undefined ? campoQuantidade : leitor).current?.focus({ preventScroll: true });
  }, [aberta, numeroEtapa, cancelar]);

  const gravar = useMutation({
    onMutate: () => queryClient.cancelQueries({ queryKey: chaveOperacao, exact: true }),
    mutationFn: (acao: Acao) => {
      const body = acao.tipo === 'leituras' ? { etapa: acao.etapa, codigo: acao.codigo } :
        acao.tipo === 'concluir' ? { quantidade: acao.quantidade } : {};
      return api<{ operacao: OperacaoEstoque }>(`${caminho}/${acao.tipo}`, { method: 'POST', body });
    },
    onSuccess: (resultado, acao) => {
      queryClient.setQueryData(chaveOperacao, resultado);
      void queryClient.invalidateQueries({ queryKey: ['coletor-estoque', empresaId, 'lista'] });
      if (acao.tipo !== 'cancelar') tocarLeitura(true);
      if (acao.tipo === 'leituras') setFeedback({ ok: true, texto: 'Leitura validada.' });
      if (acao.tipo === 'concluir') {
        const produto = resultado.operacao.produto.id;
        for (const queryKey of [
          ['produto', produto], ['produto-movimentos', produto], ['produto-localizacoes', produto], ['estoque-produtos-localizacao'],
          ['estoque-produtos-sem-localizacao'], ['estoque-bins'], ['produtos'],
        ]) void queryClient.invalidateQueries({ queryKey });
      }
    },
    onError: (erro, acao) => {
      if (acao.tipo !== 'cancelar') tocarLeitura(false);
      const revisar = !(erro instanceof ApiError) || [0, 409].includes(erro.status) || erro.status >= 500;
      setFeedback({ ok: false, texto: erro.message, revisar });
    },
    onSettled: () => {
      enviando.current = false;
      requestAnimationFrame(() => leitor.current?.focus({ preventScroll: true }));
    },
  });
  const ocupado = gravar.isPending || consulta.isFetching;

  function executar(acao: Acao) {
    if (enviando.current || ocupado) return;
    enviando.current = true;
    iniciarAudioLeitura();
    setFeedback(null);
    gravar.mutate(acao);
  }

  function ler(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' && event.key !== 'Tab') return;
    const codigo = event.currentTarget.value.trim();
    if (!codigo) return;
    event.preventDefault();
    if (!etapa || event.repeat || enviando.current || ocupado) return;
    event.currentTarget.value = '';
    executar({ tipo: 'leituras', etapa: etapa.numero, codigo });
  }

  function confirmarQuantidade(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (etapa || valorQuantidade === null) return;
    executar({ tipo: 'concluir', quantidade: valorQuantidade });
  }

  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <Button type="button" variant="ghost" className="-ml-2 px-2 text-primary-strong" onClick={voltar} disabled={gravar.isPending}>
        <ArrowLeft className="size-4" aria-hidden="true" /> Operações de estoque
      </Button>
      {consulta.isPending ? <CarregandoColetor mensagem="Carregando a operação…" /> :
        consulta.isError && !op ? <FalhaOperacao error={consulta.error} tentar={() => void consulta.refetch()} /> : op && (
          <>
            <header className="space-y-1">
              <h1 className="text-3xl leading-9 font-bold">{tiposOperacaoEstoque[op.tipo].rotulo}</h1>
              <p className="break-words text-sm text-muted-foreground">{op.produto.nome} <span className="font-mono text-xs font-semibold text-foreground">{op.produto.codigo}</span></p>
            </header>
            {aberta ? (
              <>
                <Card className="space-y-2 p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold">Leituras obrigatórias</span>
                    <span className="font-mono text-xs">{op.leituras.length}/{op.etapas.length}</span>
                  </div>
                  <Progress value={op.leituras.length} max={op.etapas.length} aria-label="Leituras obrigatórias"
                    aria-valuetext={`${op.leituras.length} de ${op.etapas.length} validadas`} />
                  <ol className="flex flex-wrap gap-x-3 gap-y-1">
                    {op.etapas.map((item, index) => {
                      const concluida = op.leituras.some(({ etapa }) => etapa === index);
                      return <li key={item.tipo} aria-current={etapa?.numero === index ? 'step' : undefined}
                        className={`flex items-center gap-1 text-xs ${concluida ? 'text-success-fg' : 'text-muted-foreground'}`}>
                        {concluida && <Check className="size-3 shrink-0" aria-hidden="true" />}
                        {item.tipo === 'produto' ? 'Produto' : item.tipo === 'origem' ? 'Origem' : op.tipo === 'inventario' ? 'Posição' : 'Destino'}
                        {concluida && <span className="sr-only"> validado</span>}
                      </li>;
                    })}
                  </ol>
                </Card>
                {feedback && <div role={feedback.ok ? 'status' : 'alert'}
                  className={`flex flex-wrap items-center gap-2 rounded-md p-3 text-sm ${feedback.ok ? 'bg-success-bg text-success-fg' : 'bg-danger-bg text-danger-fg'}`}>
                  {feedback.ok ? <Check className="size-4 shrink-0" aria-hidden="true" /> : <CircleAlert className="size-4 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 break-words">{feedback.texto}</span>
                  {feedback.revisar && <Button type="button" variant="outline" size="sm" disabled={ocupado} onClick={() => {
                    void consulta.refetch().then((resultado) => { if (resultado.isSuccess) setFeedback(null); });
                  }}>Verificar progresso</Button>}
                </div>}
                {etapa ? (
                  <Card aria-labelledby="etapa-estoque" className="space-y-3 border-t-4 border-t-primary-strong p-4 sm:p-5">
                    <div className="flex items-start gap-3">
                      <span className="rounded-md bg-navigation-active p-2 text-navigation-active-foreground">
                        {etapa.tipo === 'produto' ? <Barcode className="size-5" aria-hidden="true" /> : <MapPin className="size-5" aria-hidden="true" />}
                      </span>
                      <div className="min-w-0">
                        <h2 id="etapa-estoque" className="text-lg font-semibold">{etapa.titulo}</h2>
                        <p className="break-all font-mono text-lg font-bold text-primary-strong">{etapa.referencia}</p>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="leitura-coletor-estoque">Código da etiqueta</Label>
                      <div className="relative">
                        <ScanLine className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input key={etapa.numero} ref={leitor} id="leitura-coletor-estoque" inputMode="none" autoComplete="off"
                          autoCapitalize="off" spellCheck={false} readOnly={ocupado} maxLength={200}
                          aria-describedby="leitura-coletor-ajuda" className="h-12 pl-10 font-mono" onKeyDown={ler}
                          onBlur={(event) => {
                            if (event.relatedTarget) return;
                            requestAnimationFrame(() => {
                              if (document.hasFocus() && document.activeElement === document.body) {
                                leitor.current?.focus({ preventScroll: true });
                              }
                            });
                          }} />
                      </div>
                      <p role="status" id="leitura-coletor-ajuda" className="text-xs text-muted-foreground">
                        {gravar.isPending ? 'Validando leitura…' : 'Aponte o leitor para a etiqueta indicada.'}
                      </p>
                    </div>
                  </Card>
                ) : (
                  <Card className="border-t-4 border-t-primary-strong p-4 sm:p-5">
                    <form className="space-y-3" onSubmit={confirmarQuantidade}>
                      <div className="space-y-1.5">
                        <Label htmlFor="quantidade-operacao">{rotuloQuantidade[op.tipo]}</Label>
                        <Input ref={campoQuantidade} type="text" id="quantidade-operacao" aria-describedby="ajuda-quantidade-operacao"
                          inputMode={modo === 'medida' ? 'decimal' : 'numeric'} autoComplete="off" maxLength={18}
                          value={quantidade} readOnly={ocupado} aria-invalid={quantidade !== '' && valorQuantidade === null}
                          onChange={(event) => setQuantidade(event.target.value)} className="h-12 font-mono text-lg" />
                        <p id="ajuda-quantidade-operacao" className="text-xs text-muted-foreground">
                          {modo === 'medida' ? 'Informe até três casas decimais.' : 'Informe a quantidade em números inteiros.'}
                          {op.tipo === 'inventario' && ' Informe zero se a posição estiver vazia.'}
                        </p>
                      </div>
                      <Button type="submit" className="w-full sm:w-auto" disabled={ocupado || valorQuantidade === null}>
                        <Check className="size-4" aria-hidden="true" /> {gravar.isPending ? 'Confirmando…' : 'Confirmar quantidade'}
                      </Button>
                    </form>
                  </Card>
                )}
                <Button type="button" variant="ghost" className="px-2 text-danger-fg" disabled={ocupado} onClick={() => setCancelar(true)}>
                  Cancelar operação
                </Button>
                {cancelar && <ConfirmacaoColetor titulo="Cancelar operação"
                  descricao="As leituras ficam no histórico e esta operação será encerrada sem alterar o estoque."
                  acao="Cancelar operação" alerta cancelar={() => setCancelar(false)} confirmar={() => {
                    setCancelar(false);
                    executar({ tipo: 'cancelar' });
                  }} />}
              </>
            ) : (
              <EstadoColetor icon={op.status === 'concluida' ? PackageCheck : ClipboardList}
                titulo={op.status === 'concluida' ? 'Operação concluída' : 'Operação cancelada'}
                descricao={op.quantidade === null ? 'Esta operação foi encerrada.' : `Quantidade registrada: ${numero.format(op.quantidade)}.`}>
                <dl className="grid w-full grid-cols-2 gap-3 text-sm">
                  {op.origem && <div><dt className="text-muted-foreground">Origem</dt><dd className="break-words font-medium">{op.origem.codigo}</dd></div>}
                  {op.destino && <div><dt className="text-muted-foreground">{op.tipo === 'inventario' ? 'Posição' : 'Destino'}</dt><dd className="break-words font-medium">{op.destino.codigo}</dd></div>}
                  {op.documento && <div><dt className="text-muted-foreground">Documento</dt><dd className="break-words font-medium">{op.documento}</dd></div>}
                </dl>
                {op.leituras.length > 0 && <details className="w-full rounded-md border p-2">
                  <summary className="min-h-9 cursor-pointer text-sm font-medium">Leituras registradas</summary>
                  <ul className="divide-y">
                    {op.leituras.map(({ etapa: numeroEtapa, codigo, em }) => <li key={numeroEtapa} className="flex flex-wrap justify-between gap-2 py-1.5 text-xs">
                      <span className="break-all font-mono">{codigo}</span><time dateTime={em}>{dataHora.format(new Date(em))}</time>
                    </li>)}
                  </ul>
                </details>}
                <Button type="button" onClick={voltar}>Voltar às operações</Button>
              </EstadoColetor>
            )}
          </>
        )}
    </div>
  );
}
