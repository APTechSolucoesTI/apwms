import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Barcode, Check, CircleAlert, Keyboard, Loader2, PackageCheck, Ruler, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmacaoColetor } from './confirmacao-coletor';
import { codigoCorresponde, formatarQuantidade, lerMetragem, type ItemSeparacao, type RegistroSeparacao } from './separacao';
import { iniciarAudioLeitura, tocarLeitura } from './som-leitura';

export function PainelLeitura({ item, ocupado, indisponivel, registrar }: {
  item: ItemSeparacao;
  ocupado: boolean;
  indisponivel: boolean;
  registrar: (registro: RegistroSeparacao) => Promise<boolean>;
}) {
  const leitor = useRef<HTMLInputElement>(null);
  const metrosInput = useRef<HTMLInputElement>(null);
  const [codigo, setCodigo] = useState('');
  const [digitacao, setDigitacao] = useState(false);
  const [erroLeitura, setErroLeitura] = useState('');
  const [etiquetaConferida, setEtiquetaConferida] = useState(false);
  const [identificacao, setIdentificacao] = useState<Pick<RegistroSeparacao, 'codigo' | 'manual'>>({});
  const [leiturasKit, setLeiturasKit] = useState<Record<string, number>>({});
  const [metros, setMetros] = useState('');
  const [observacao, setObservacao] = useState('');
  const [erroMedida, setErroMedida] = useState('');
  const [dialogo, setDialogo] = useState<'manual' | 'divergencia' | null>(null);
  const [notaDivergencia, setNotaDivergencia] = useState('');
  const kit = item.modo_separacao === 'kit';
  const medida = item.modo_separacao === 'medida';
  const esperada = Number(item.qtd_confirmada);
  const atual = Number(item.qtd_coletada);
  const codigos = item.codigo_etiqueta_ml ? [item.codigo_etiqueta_ml, item.ean, item.sku] : [item.inventory_id, item.ean, item.sku, item.mlb_id];
  const semCodigo = !codigos.some((valor) => valor?.trim());
  const componentes = item.componentes ?? [];
  const quantidadeZero = esperada === 0;
  const verificarKit = kit && etiquetaConferida && !quantidadeZero;
  const registrarMedida = medida && (etiquetaConferida || semCodigo);
  const kitConferido = componentes.length > 0 && componentes.every((componente) => (leiturasKit[componente.id] ?? 0) === componente.quantidade);
  const leitorAtivo = !registrarMedida && (!semCodigo || verificarKit);
  const bloqueado = ocupado || indisponivel;

  useEffect(() => {
    if (leitorAtivo) leitor.current?.focus({ preventScroll: true });
    if (registrarMedida) metrosInput.current?.focus({ preventScroll: true });
  }, [leitorAtivo, registrarMedida]);

  async function salvar(registro: RegistroSeparacao) {
    if (!(await registrar(registro))) {
      leitor.current?.focus({ preventScroll: true });
      return;
    }
    setCodigo('');
    setErroLeitura('');
    if (!registro.ok) return;
    setEtiquetaConferida(false);
    setIdentificacao({});
    setLeiturasKit({});
    setMetros('');
    setObservacao('');
    leitor.current?.focus({ preventScroll: true });
  }

  function confirmarEtiqueta(prova: Pick<RegistroSeparacao, 'codigo' | 'manual'>) {
    iniciarAudioLeitura();
    setErroLeitura('');
    if (medida || (kit && !quantidadeZero)) {
      setEtiquetaConferida(true);
      setIdentificacao(prova);
      setCodigo('');
      return;
    }
    void salvar({ ok: true, ...prova, qtdColetada: quantidadeZero ? 0 : undefined });
  }

  function ler(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!codigo.trim() || bloqueado) return;
    iniciarAudioLeitura();
    if (verificarKit) {
      const candidatos = componentes.filter((componente) => codigoCorresponde(codigo, [componente.gtin, componente.sku]));
      const candidato = candidatos[0];
      if (candidatos.length !== 1 || !candidato || !Number.isInteger(candidato.quantidade)) {
        setErroLeitura('Não foi possível identificar o componente pelo código. Confira a lista e marque a quantidade após contar.');
        tocarLeitura(false);
      } else if ((leiturasKit[candidato.id] ?? 0) >= candidato.quantidade) {
        setErroLeitura('Este componente já está completo. Confira os outros componentes.');
        tocarLeitura(false);
      } else {
        setLeiturasKit((anterior) => ({ ...anterior, [candidato.id]: (anterior[candidato.id] ?? 0) + 1 }));
        setErroLeitura('');
        tocarLeitura(true);
      }
      setCodigo('');
    } else if (codigoCorresponde(codigo, codigos)) {
      setCodigo('');
      confirmarEtiqueta({ codigo: codigo.trim() });
    } else {
      setErroLeitura('A etiqueta não corresponde ao produto desta posição. Confira o item e leia novamente.');
      tocarLeitura(false);
      setCodigo('');
    }
    leitor.current?.focus({ preventScroll: true });
  }

  function confirmarMedida(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (bloqueado) return;
    const valor = lerMetragem(metros);
    if (valor === null || (valor <= 0 && !quantidadeZero)) {
      setErroMedida('Informe a metragem coletada. Use vírgula para as casas decimais, por exemplo 2,5.');
    } else if (valor > esperada) {
      setErroMedida(`A metragem não pode ultrapassar ${formatarQuantidade(esperada)} m.`);
    } else if (valor < atual && item.status_item !== 'erro') {
      setErroMedida('Informe o total coletado até agora. Para corrigir um valor anterior, registre a divergência ou desfaça a última confirmação.');
    } else {
      setErroMedida('');
      void salvar({ ok: true, ...identificacao, qtdColetada: valor, observacao: observacao.trim() || undefined });
      return;
    }
    metrosInput.current?.focus();
  }

  return (
    <Card className="gap-3 border-t-4 border-t-primary-strong p-3 sm:gap-4 sm:p-5" aria-labelledby="acao-coletor">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-navigation-active text-navigation-active-foreground">
          {registrarMedida ? <Ruler className="size-5" aria-hidden="true" /> : verificarKit ? <PackageCheck className="size-5" aria-hidden="true" /> : <ScanLine className="size-5" aria-hidden="true" />}
        </span>
        <div>
          <h2 id="acao-coletor" className="text-lg font-semibold leading-tight">
            {registrarMedida ? 'Registre a metragem' : verificarKit ? 'Confira os componentes' : semCodigo ? 'Confira o produto' : 'Leia a etiqueta'}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {registrarMedida ? 'Informe o total de metros coletados.' : verificarKit ? 'Leia ou conte cada componente de um kit.' : semCodigo ? 'Este produto está sem código para leitura.' : 'Use o leitor ou digite o código.'}
          </p>
        </div>
      </div>

      {item.status_item === 'erro' && (
        <p className="flex items-start gap-2 rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-fg">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Divergência em aberto. Confira o produto novamente para resolver.
        </p>
      )}

      {leitorAtivo && (
        <form onSubmit={ler} className={verificarKit ? 'sticky top-0 z-10 space-y-2 bg-card py-2' : 'space-y-2'}>
          <Label htmlFor="codigo-coletor" className="block text-sm leading-5">{verificarKit ? 'Código do componente' : 'Código da etiqueta'}</Label>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Barcode className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input ref={leitor} id="codigo-coletor" value={codigo} autoComplete="off" autoCapitalize="off" spellCheck={false}
                inputMode={digitacao ? 'text' : 'none'} enterKeyHint="done" readOnly={bloqueado} maxLength={120}
                onChange={(event) => setCodigo(event.target.value)} onPointerDown={() => setDigitacao(true)}
                onKeyDown={(event) => { if (event.key === 'Tab' && !event.shiftKey && codigo.trim() && !digitacao) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
                placeholder="Bipe ou toque para digitar" aria-invalid={Boolean(erroLeitura)}
                aria-describedby={erroLeitura ? 'erro-leitura-coletor' : undefined}
                className="h-12 pl-9 font-mono text-base placeholder:font-sans placeholder:text-xs sm:h-12" />
            </div>
            <Button type="submit" className="h-12 shrink-0 px-3 sm:h-12" disabled={bloqueado || !codigo.trim()}>Validar</Button>
          </div>
          {erroLeitura && (
            <p id="erro-leitura-coletor" role="alert" className="flex items-start gap-2 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{erroLeitura}
            </p>
          )}
        </form>
      )}

      {verificarKit && (
        <>
          {componentes.length ? (
            <ul className="space-y-1" aria-label="Componentes do kit">
              {componentes.map((componente) => {
                const lidos = leiturasKit[componente.id] ?? 0;
                const conferiu = lidos === componente.quantidade;
                return (
                  <li key={componente.id}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 py-2 hover:bg-muted/70">
                      <input type="checkbox" checked={conferiu} disabled={bloqueado} className="size-4 shrink-0 accent-primary-strong"
                        onChange={(event) => setLeiturasKit((anterior) => ({ ...anterior, [componente.id]: event.target.checked ? componente.quantidade : 0 }))} />
                      <span className="min-w-0 flex-1 break-words">
                        <span className="block text-sm font-medium">{componente.nome || componente.sku || 'Componente'}</span>
                        {componente.sku && componente.nome && <span className="block font-mono text-xs text-muted-foreground">{componente.sku}</span>}
                        {!!componente.localizacoes?.length && <span className="block text-xs text-muted-foreground">{componente.localizacoes.map(localizacao => localizacao.etiqueta).join(' · ')}</span>}
                      </span>
                      <span className="shrink-0 text-right font-mono text-xs" role="status" aria-label={`${formatarQuantidade(lidos)} de ${formatarQuantidade(componente.quantidade)} conferidos`}>
                        {formatarQuantidade(lidos)} / {formatarQuantidade(componente.quantidade)}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg">Este kit está sem componentes cadastrados. Registre uma divergência para revisar o cadastro.</p>
          )}
          <Button type="button" className="min-h-11" disabled={bloqueado || !kitConferido}
            onClick={() => void salvar({ ok: true, ...identificacao, componentes: leiturasKit })}>
            <Check className="size-4" aria-hidden="true" />Confirmar 1 kit
          </Button>
        </>
      )}

      {registrarMedida && (
        <form onSubmit={confirmarMedida} className="space-y-3" noValidate>
          {item.orientacao_medida && <p className="rounded-md bg-navigation-active px-3 py-2 text-sm text-navigation-active-foreground">{item.orientacao_medida}</p>}
          <div className="space-y-1.5">
            <Label htmlFor="metros-coletor">Total coletado (metros)</Label>
            <Input ref={metrosInput} id="metros-coletor" inputMode="decimal" value={metros} readOnly={bloqueado}
              placeholder="Ex.: 2,5" aria-invalid={Boolean(erroMedida)} aria-describedby={erroMedida ? 'erro-medida-coletor' : undefined}
              onChange={(event) => { setMetros(event.target.value); setErroMedida(''); }} className="h-11 font-mono text-base" />
            {erroMedida && <p id="erro-medida-coletor" role="alert" className="text-sm text-danger-fg">{erroMedida}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="observacao-medida">Detalhes da medição <span className="font-normal text-muted-foreground">(opcional)</span></Label>
            <Input id="observacao-medida" value={observacao} maxLength={500} readOnly={bloqueado}
              onChange={(event) => setObservacao(event.target.value)} className="h-11 text-base" />
          </div>
          <Button type="submit" className="min-h-11 w-full" disabled={bloqueado || !metros.trim()}>
            <Check className="size-4" aria-hidden="true" />Confirmar metragem
          </Button>
        </form>
      )}

      <div className="flex flex-wrap justify-between gap-x-2 border-t pt-1">
        {!verificarKit && !registrarMedida && (
          <Button type="button" variant="ghost" size="sm" disabled={bloqueado} className="min-h-11 px-2 text-xs text-primary-strong"
            onClick={() => setDialogo('manual')}>
            <Keyboard className="size-4" aria-hidden="true" />{kit ? 'Conferir etiqueta do kit' : 'Confirmar manualmente'}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={bloqueado} className="min-h-11 px-2 text-xs text-danger-fg"
          onClick={() => { setNotaDivergencia(''); setDialogo('divergencia'); }}>
          Reportar divergência
        </Button>
      </div>
      {ocupado && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Salvando conferência…</p>}

      {dialogo === 'manual' && (
        <ConfirmacaoColetor titulo={kit || medida ? 'Confirmar etiqueta manualmente' : 'Confirmar produto manualmente'}
          descricao={quantidadeZero ? 'Confirme que este item não exige nenhuma unidade nesta remessa.' : 'Compare a etiqueta ou o SKU com os dados do produto antes de confirmar.'}
          acao={quantidadeZero && !medida ? 'Confirmar sem unidades' : kit || medida ? 'Confirmar etiqueta' : atual === esperada ? 'Reconferir produto' : 'Confirmar 1 unidade'}
          cancelar={() => setDialogo(null)} confirmar={() => { setDialogo(null); confirmarEtiqueta({ manual: true }); }}>
          {!semCodigo && !quantidadeZero && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md bg-muted px-3 py-2 text-sm">
              {[
                ['Etiqueta Full', item.codigo_etiqueta_ml ?? item.inventory_id], ['EAN', item.ean], ['SKU', item.sku], ['MLB', item.mlb_id],
              ].filter(([, valor]) => Boolean(valor)).map(([nome, valor]) => (
                <div key={nome} className="contents">
                  <dt className="text-muted-foreground">{nome}</dt><dd className="font-mono break-all">{valor}</dd>
                </div>
              ))}
            </dl>
          )}
        </ConfirmacaoColetor>
      )}
      {dialogo === 'divergencia' && (
        <ConfirmacaoColetor titulo="Registrar divergência" descricao="O item ficará pendente até que você confira o produto novamente. A quantidade já registrada será mantida."
          acao="Registrar divergência" alerta cancelar={() => setDialogo(null)}
          confirmar={() => { setDialogo(null); void salvar({ ok: false, observacao: notaDivergencia.trim() || undefined }); }}>
          <div className="space-y-1.5">
            <Label htmlFor="nota-divergencia">O que aconteceu? <span className="font-normal text-muted-foreground">(opcional)</span></Label>
            <Input id="nota-divergencia" value={notaDivergencia} maxLength={500} onChange={(event) => setNotaDivergencia(event.target.value)} />
          </div>
        </ConfirmacaoColetor>
      )}
    </Card>
  );
}
