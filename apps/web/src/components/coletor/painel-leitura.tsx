import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Barcode, Check, CircleAlert, Loader2, MapPin, PackageCheck, Ruler, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmacaoColetor } from './confirmacao-coletor';
import {
  codigoCorresponde, formatarQuantidade, lerMetragem,
  type ComponenteKit, type ItemSeparacao, type LeituraComponente, type LocalizacaoColeta, type RegistroSeparacao,
} from './separacao';
import { iniciarAudioLeitura, tocarLeitura } from './som-leitura';

function codigosComponente(componente: ComponenteKit) {
  return [componente.gtin, componente.sku, `WMS-P:${componente.id}`];
}

function enderecoCorresponde(codigo: string, enderecos: LocalizacaoColeta[]) {
  return enderecos.some(({ etiqueta, codigo: endereco }) => codigoCorresponde(codigo, [etiqueta, endereco]));
}

export function PainelLeitura({ item, etapa, ocupado, indisponivel, registrar }: {
  item: ItemSeparacao;
  etapa: 'separar' | 'conferir';
  ocupado: boolean;
  indisponivel: boolean;
  registrar: (registro: RegistroSeparacao) => Promise<boolean>;
}) {
  const leitor = useRef<HTMLInputElement>(null);
  const metrosInput = useRef<HTMLInputElement>(null);
  const salvando = useRef(false);
  const [codigo, setCodigo] = useState('');
  const [localizacao, setLocalizacao] = useState('');
  const [produtoLido, setProdutoLido] = useState('');
  const [localComponente, setLocalComponente] = useState('');
  const [leituras, setLeituras] = useState<LeituraComponente[]>([]);
  const [quantidades, setQuantidades] = useState<Record<string, number>>({});
  const [feedback, setFeedback] = useState<{ ok: boolean; texto: string }>();
  const [metros, setMetros] = useState('');
  const [observacao, setObservacao] = useState('');
  const [nota, setNota] = useState('');
  const [divergencia, setDivergencia] = useState(false);
  const kit = item.modo_separacao === 'kit';
  const medida = item.modo_separacao === 'medida';
  const componentes = item.componentes ?? [];
  const componente = produtoLido && kit ? componentes.find(parte => (quantidades[parte.id] ?? 0) < parte.quantidade) : undefined;
  const emSeparacao = etapa === 'separar';
  const buscaLocal = emSeparacao && (kit ? !!componente && !localComponente : !localizacao);
  const lerQuantidade = !!produtoLido && medida;
  const bloqueado = ocupado || indisponivel;
  const codigosProduto = [item.codigo_etiqueta_ml, item.inventory_id, item.sku, item.ean, item.codigo_catalogo,
    item.produto_id ? `WMS-P:${item.produto_id}` : undefined];
  const enderecos = (componente ? componente.localizacoes : item.localizacoes) ?? [];
  const problema = (!item.produto_id && 'O SKU precisa identificar um único produto ativo no catálogo da empresa.')
    || (!codigosProduto.some(Boolean) && 'Cadastre uma etiqueta para este produto antes de continuar.')
    || (kit && !componentes.length && 'Revise a composição deste kit para continuar.')
    || (buscaLocal && !enderecos.length && 'Cadastre uma localização de coleta para continuar.');
  const titulo = buscaLocal ? 'Leia a localização' : lerQuantidade ? 'Registre a metragem' : componente ? 'Leia o componente' : 'Leia a etiqueta do produto';
  const descricao = buscaLocal ? enderecos.map(endereco => endereco.etiqueta).join(' · ')
    : lerQuantidade ? 'Informe o total coletado em metros.'
    : componente ? `${componente.nome || componente.sku} · ${(quantidades[componente.id] ?? 0) + 1} de ${componente.quantidade}`
    : kit ? 'Leia a etiqueta para iniciar a validação dos componentes.' : 'Use o leitor do coletor para validar uma unidade.';

  useEffect(() => {
    if (bloqueado || divergencia || problema) return;
    (lerQuantidade ? metrosInput : leitor).current?.focus({ preventScroll: true });
  }, [bloqueado, buscaLocal, componente?.id, divergencia, lerQuantidade, problema]);

  function mostrar(ok: boolean, texto: string) {
    setFeedback({ ok, texto });
    tocarLeitura(ok);
  }

  function reiniciar() {
    setCodigo('');
    setLocalizacao('');
    setProdutoLido('');
    setLocalComponente('');
    setLeituras([]);
    setQuantidades({});
    setMetros('');
    setObservacao('');
  }

  async function salvar(registro: RegistroSeparacao) {
    if (salvando.current) return;
    salvando.current = true;
    setFeedback(undefined);
    try {
      if (await registrar(registro) || !lerQuantidade) reiniciar();
    } finally {
      salvando.current = false;
      queueMicrotask(() => (lerQuantidade ? metrosInput : leitor).current?.focus({ preventScroll: true }));
    }
  }

  function ler(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lido = codigo.trim();
    if (!lido || bloqueado || salvando.current || problema) return;
    iniciarAudioLeitura();
    setCodigo('');
    if (buscaLocal) {
      if (!enderecoCorresponde(lido, enderecos)) return mostrar(false, 'Localização incorreta. Leia um dos endereços indicados.');
      (componente ? setLocalComponente : setLocalizacao)(lido);
      return mostrar(true, 'Localização validada. Leia o produto.');
    }
    if (componente) {
      const partesLidas = componentes.filter(parte => codigoCorresponde(lido, codigosComponente(parte)));
      if (partesLidas.length !== 1 || partesLidas[0]?.id !== componente.id) return mostrar(false, 'Código incorreto. Leia o componente indicado.');
      const quantas = (quantidades[componente.id] ?? 0) + 1;
      const avancadas = { ...quantidades, [componente.id]: quantas };
      const evidencias = [...leituras, { codigo: lido, localizacao: localComponente || undefined }];
      if (componentes.every(parte => avancadas[parte.id] === parte.quantidade)) {
        void salvar({ ok: true, codigo: produtoLido, leiturasComponentes: evidencias });
        return;
      }
      setQuantidades(avancadas);
      setLeituras(evidencias);
      if (quantas === componente.quantidade) setLocalComponente('');
      return mostrar(true, 'Componente validado. Continue a leitura.');
    }
    if (!codigoCorresponde(lido, codigosProduto)) return mostrar(false, 'Produto incorreto. Leia a etiqueta do item indicado.');
    if (kit || medida) {
      setProdutoLido(lido);
      return mostrar(true, kit ? 'Etiqueta validada. Leia os componentes.' : 'Etiqueta validada. Informe a metragem.');
    }
    void salvar({ ok: true, codigo: lido, localizacao: localizacao || undefined });
  }

  function confirmarMedida(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (bloqueado || !produtoLido) return;
    const valor = lerMetragem(metros);
    const atual = Number(item.qtd_coletada);
    if (valor === null || valor < atual || (emSeparacao && valor <= atual) || valor > Number(item.qtd_confirmada)) {
      mostrar(false, `Informe um total entre ${formatarQuantidade(atual)} e ${formatarQuantidade(Number(item.qtd_confirmada))} m.`);
      metrosInput.current?.focus();
      return;
    }
    void salvar({ ok: true, codigo: produtoLido, localizacao: localizacao || undefined, qtdColetada: valor, observacao: observacao.trim() || undefined });
  }

  const Icone = buscaLocal ? MapPin : lerQuantidade ? Ruler : componente ? PackageCheck : ScanLine;
  return (
    <Card className="gap-3 border-t-4 border-t-primary-strong p-3 sm:gap-4 sm:p-5" aria-labelledby="acao-coletor">
      <header className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-navigation-active text-navigation-active-foreground">
          <Icone className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id="acao-coletor" className="text-lg font-semibold leading-tight">{titulo}</h2>
          <p className="mt-0.5 break-words text-sm text-muted-foreground">{descricao}</p>
        </div>
      </header>

      {problema && <p role="alert" className="rounded-md bg-warning-bg p-3 text-sm text-warning-fg">{problema}</p>}
      {item.status_item === 'erro' && <p className="rounded-md bg-warning-bg p-3 text-sm text-warning-fg">Divergência em aberto. Confira o produto novamente.</p>}

      {feedback && (
        <p role={feedback.ok ? 'status' : 'alert'} className={`flex items-start gap-2 rounded-md p-3 text-sm ${feedback.ok ? 'bg-success-bg text-success-fg' : 'bg-danger-bg text-danger-fg'}`}>
          {feedback.ok ? <Check className="size-4 shrink-0" aria-hidden="true" /> : <CircleAlert className="size-4 shrink-0" aria-hidden="true" />}
          {feedback.texto}
        </p>
      )}

      {!problema && !lerQuantidade && (
        <form onSubmit={ler} className="space-y-2">
          <Label htmlFor="codigo-coletor">{buscaLocal ? 'Código da localização' : componente ? 'Código do componente' : 'Código da etiqueta'}</Label>
          <div className="relative">
            <Barcode className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input ref={leitor} id="codigo-coletor" value={codigo} autoComplete="off" autoCapitalize="off" spellCheck={false}
              inputMode="none" enterKeyHint="done" readOnly={bloqueado} maxLength={240}
              onChange={event => setCodigo(event.target.value)} onPaste={event => event.preventDefault()} onDrop={event => event.preventDefault()}
              onKeyDown={event => {
                if ((event.key === 'Tab' && codigo.trim() && !event.shiftKey)) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
                if (event.key === 'Enter' && event.repeat) event.preventDefault();
              }}
              placeholder="Aguardando leitura" aria-invalid={feedback?.ok === false} className="h-12 pl-9 font-mono text-base placeholder:font-sans placeholder:text-sm" />
          </div>
        </form>
      )}

      {kit && !!componentes.length && (
        <ul className="space-y-1" aria-label="Componentes do kit">
          {componentes.map(parte => (
            <li key={parte.id} className={`flex min-h-11 items-center gap-2 rounded-md border px-3 py-2 text-sm ${parte.id === componente?.id ? 'border-primary-strong' : ''}`}>
              {quantidades[parte.id] === parte.quantidade && <Check className="size-4 shrink-0 text-success-fg" aria-hidden="true" />}
              <span className="min-w-0 flex-1 break-words">{parte.nome || parte.sku || 'Componente'}</span>
              <span className="shrink-0 font-mono tabular-nums">{quantidades[parte.id] ?? 0} / {parte.quantidade}</span>
            </li>
          ))}
        </ul>
      )}

      {lerQuantidade && (
        <form onSubmit={confirmarMedida} className="space-y-3" noValidate>
          {item.orientacao_medida && <p className="rounded-md bg-navigation-active p-3 text-sm text-navigation-active-foreground">{item.orientacao_medida}</p>}
          <div className="space-y-1.5">
            <Label htmlFor="metros-coletor">Total coletado (metros)</Label>
            <Input ref={metrosInput} id="metros-coletor" inputMode="decimal" value={metros} readOnly={bloqueado}
              placeholder="Ex. 2,5" onChange={event => setMetros(event.target.value)} className="h-11 font-mono text-base" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="observacao-medida">Observação da medição (opcional)</Label>
            <Input id="observacao-medida" value={observacao} maxLength={500} readOnly={bloqueado}
              onChange={event => setObservacao(event.target.value)} className="h-11 text-base" />
          </div>
          <Button type="submit" className="min-h-11 w-full" disabled={bloqueado || !metros.trim()}>
            <Check className="size-4" aria-hidden="true" />Confirmar metragem
          </Button>
        </form>
      )}

      <Button type="button" variant="ghost" size="sm" disabled={bloqueado} className="min-h-11 self-start px-2 text-danger-fg"
        onClick={() => { setNota(''); setDivergencia(true); }}>Reportar divergência</Button>
      {ocupado && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Registrando leitura…</p>}

      {divergencia && (
        <ConfirmacaoColetor titulo="Registrar divergência" descricao="O item ficará pendente até uma nova leitura. A quantidade registrada será mantida."
          acao="Registrar divergência" alerta cancelar={() => setDivergencia(false)}
          confirmar={() => { setDivergencia(false); void salvar({ ok: false, observacao: nota.trim() || undefined }); }}>
          <div className="space-y-1.5">
            <Label htmlFor="nota-divergencia">O que aconteceu? (opcional)</Label>
            <Input id="nota-divergencia" value={nota} maxLength={500} onChange={event => setNota(event.target.value)} />
          </div>
        </ConfirmacaoColetor>
      )}
    </Card>
  );
}
