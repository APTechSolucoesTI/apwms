import { useRef, useState } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronDown, CircleAlert, ClipboardList, LockKeyhole, MapPin, Package, PackageCheck, Pause, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { ConfirmacaoColetor } from './confirmacao-coletor';
import { CarregandoColetor, EstadoColetor } from './estado-coletor';
import { PainelLeitura } from './painel-leitura';
import { FinalizarColetor } from './finalizar-coletor';
import { tocarLeitura } from './som-leitura';
import {
  estaConferido, exibicaoItem, formatarQuantidade, proximoItemPendente, remessaAberta,
  type AtualizacaoItem, type ItemSeparacao, type RegistroSeparacao,
} from './separacao';

type UltimoRegistro = { item: AtualizacaoItem; quantidadeAnterior: number; conferenciaAnterior?: number };
type Comando = { itemId: string; registro: RegistroSeparacao; operacaoId: string; etapa?: 'separar' | 'conferir' } | { desfazer: UltimoRegistro };

function itensQuery(remessaId: string) {
  return queryOptions({
    queryKey: ['separacao-itens', remessaId],
    queryFn: ({ signal }) => api<{ itens: ItemSeparacao[] }>(`/api/separacao/remessa/${remessaId}/itens`, { signal }),
    staleTime: 0,
  });
}

export function WizardSeparacao({ remessaId, voltarParaFila }: { remessaId: string; voltarParaFila: () => void }) {
  const queryClient = useQueryClient();
  const opcoesItens = itensQuery(remessaId);
  const separacao = useQuery(opcoesItens);
  const remessa = useQuery({
    queryKey: ['remessa', remessaId],
    queryFn: ({ signal }) => api<{ remessa: { id_remessa_ml: string; status_wms: string; nf_numero: string | null } }>(`/api/remessas-full/${remessaId}`, { signal }),
  });
  const processando = useRef(false);
  const [itemAtivo, setItemAtivo] = useState<string>();
  const [revisaoLeitor, setRevisaoLeitor] = useState(0);
  const [ultimoRegistro, setUltimoRegistro] = useState<UltimoRegistro>();
  const [dialogo, setDialogo] = useState<'pausa' | 'desfazer' | null>(null);
  const [notificacao, setNotificacao] = useState<{ tipo: 'erro' | 'sucesso'; texto: string }>();
  const [sincronizar, setSincronizar] = useState(false);

  const gravar = useMutation({
    retry: (falhas, erro) => falhas === 0 && erro instanceof ApiError && erro.status === 0,
    mutationFn: async (comando: Comando) => {
      if ('desfazer' in comando) {
        const { item: anterior, quantidadeAnterior, conferenciaAnterior } = comando.desfazer;
        const { itens } = await queryClient.fetchQuery(opcoesItens);
        const persistido = itens.find(({ id }) => id === anterior.id);
        if (!persistido || persistido.atualizado_em !== anterior.atualizado_em) {
          throw new ApiError(409, 'item_modificado', 'Este item foi atualizado desde a última leitura. Confira a quantidade atual na lista.');
        }
        return api<{ item: AtualizacaoItem }>(`/api/separacao/item/${anterior.id}/voltar`, {
          method: 'POST', body: { qtd_coletada: quantidadeAnterior, qtd_conferida_zpl: conferenciaAnterior, atualizado_em: anterior.atualizado_em },
        });
      }
      const { itemId, registro } = comando;
      return api<{ item: AtualizacaoItem }>(`/api/separacao/item/${itemId}/conferir`, {
        method: 'POST', body: { ok: registro.ok, qtd_coletada: registro.qtdColetada, observacao: registro.observacao,
          codigo: registro.codigo, manual: registro.manual, componentes: registro.componentes, operacaoId: comando.operacaoId, etapa: comando.etapa },
      });
    },
  });

  const lista = separacao.data?.itens ?? [];
  const selecionado = lista.find((atual) => atual.id === itemAtivo && !estaConferido(atual));
  const item = selecionado ?? proximoItemPendente(lista);
  const etapa = item?.codigo_etiqueta_ml ? (Number(item.qtd_coletada) < Number(item.qtd_confirmada) ? 'separar' : 'conferir') : undefined;
  const concluidos = lista.filter(estaConferido).length;
  const tituloRemessa = remessa.data?.remessa.id_remessa_ml;
  const bloqueada = Boolean(remessa.data && !remessaAberta(remessa.data.remessa.status_wms));
  const erro = remessa.error ?? separacao.error;
  const restrita = erro instanceof ApiError && [401, 403, 404].includes(erro.status);
  const carregando = remessa.isPending || separacao.isPending;

  async function atualizarItens() {
    const resultado = await separacao.refetch();
    if (resultado.isSuccess) setSincronizar(false);
    return resultado.isSuccess;
  }

  async function executar(comando: Comando, quantidadeAnterior?: number, conferenciaAnterior?: number) {
    if (processando.current || bloqueada || sincronizar) return false;
    processando.current = true;
    setNotificacao(undefined);
    try {
      const { item: atualizado } = await gravar.mutateAsync(comando);
      await queryClient.cancelQueries({ queryKey: opcoesItens.queryKey });
      let itensAtuais: ItemSeparacao[] = [];
      queryClient.setQueryData(opcoesItens.queryKey, (anterior) => {
        if (!anterior) return anterior;
        itensAtuais = anterior.itens.map((linha) => linha.id === atualizado.id ? { ...linha, ...atualizado } : linha);
        return { itens: itensAtuais };
      });
      if ('desfazer' in comando) {
        setUltimoRegistro(undefined);
        setItemAtivo(atualizado.id);
        setRevisaoLeitor((revisao) => revisao + 1);
        setNotificacao({ tipo: 'sucesso', texto: 'Última confirmação desfeita.' });
      } else if (comando.registro.ok) {
        setUltimoRegistro({ item: atualizado, quantidadeAnterior: quantidadeAnterior ?? 0, conferenciaAnterior });
        const salvo = itensAtuais.find((linha) => linha.id === atualizado.id);
        if (salvo && estaConferido(salvo)) {
          setItemAtivo(proximoItemPendente(itensAtuais, atualizado.id)?.id);
          setNotificacao({ tipo: 'sucesso', texto: 'Item conferido.' });
        } else {
          setItemAtivo(atualizado.id);
          const coletaCompleta = item?.codigo_etiqueta_ml && comando.etapa === 'separar' && Number(atualizado.qtd_coletada) === Number(item.qtd_confirmada);
          setNotificacao({ tipo: 'sucesso', texto: coletaCompleta ? 'Separação completa. Confira as unidades deste item.' : 'Quantidade registrada. Continue neste item.' });
        }
      } else {
        setUltimoRegistro(undefined);
        setNotificacao({ tipo: 'sucesso', texto: 'Divergência registrada. Este item precisa de nova conferência.' });
      }
      if (atualizado.status_item !== 'erro' && 'vibrate' in navigator) navigator.vibrate(35);
      tocarLeitura(atualizado.status_item !== 'erro');
      void queryClient.invalidateQueries({ queryKey: opcoesItens.queryKey });
      return true;
    } catch (falha) {
      tocarLeitura(false);
      if (falha instanceof ApiError && falha.code === 'item_modificado') {
        setUltimoRegistro(undefined);
        setNotificacao({ tipo: 'erro', texto: falha.message });
      } else if (falha instanceof ApiError && falha.code === 'etapa_alterada') {
        setNotificacao({ tipo: 'erro', texto: falha.message });
        await atualizarItens();
      } else if (falha instanceof ApiError && falha.code === 'separacao_fechada') {
        setNotificacao({ tipo: 'erro', texto: 'A remessa foi encerrada para separação. Volte à fila para continuar.' });
        void remessa.refetch();
      } else if (!(falha instanceof ApiError) || falha.status === 0 || falha.status >= 500) {
        setSincronizar(true);
        setNotificacao({ tipo: 'erro', texto: 'Não foi possível confirmar o resultado. Confira a quantidade registrada antes de repetir a leitura.' });
        await atualizarItens();
      } else {
        setNotificacao({ tipo: 'erro', texto: [409, 422].includes(falha.status) ? falha.message : 'Não foi possível registrar a conferência. Tente novamente.' });
      }
      return false;
    } finally {
      processando.current = false;
    }
  }

  function pausar() {
    voltarParaFila();
    toast.success('Separação pausada', { description: 'O progresso registrado fica disponível ao reabrir a remessa.' });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-3 sm:space-y-4">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Button type="button" variant="ghost" size="sm" className="-ml-2 min-h-11 px-2 text-primary-strong"
            disabled={gravar.isPending} onClick={() => item && !bloqueada ? setDialogo('pausa') : voltarParaFila()}>
            <ArrowLeft className="size-4" aria-hidden="true" /> Fila de separação
          </Button>
          <h1 className="text-3xl leading-9 font-bold">Separação</h1>
          {tituloRemessa && <p className="mt-0.5 text-xs text-muted-foreground">Remessa <span className="font-mono font-semibold break-all text-foreground">{tituloRemessa}</span></p>}
        </div>
        {item && !bloqueada && !restrita && (
          <Button type="button" variant="outline" size="sm" className="mt-1 min-h-11 shrink-0 px-3"
            disabled={gravar.isPending} onClick={() => setDialogo('pausa')}>
            <Pause className="size-4" aria-hidden="true" /> Pausar
          </Button>
        )}
      </header>

      {carregando && !restrita ? <CarregandoColetor mensagem="Carregando itens da remessa…" /> : restrita || (erro && (!separacao.data || !remessa.data)) ? (
        <EstadoColetor icon={restrita ? LockKeyhole : CircleAlert} erro
          titulo={erro instanceof ApiError && erro.status === 404 ? 'Remessa não encontrada' : restrita ? 'Acesso restrito' : 'Não foi possível carregar a separação'}
          descricao={restrita ? 'Volte à fila para consultar as remessas disponíveis.' : 'Verifique a conexão e tente carregar os itens novamente.'}>
          <Button variant="outline" onClick={restrita ? voltarParaFila : () => { void separacao.refetch(); void remessa.refetch(); }}>
            {restrita ? 'Voltar à fila' : 'Tentar novamente'}
          </Button>
        </EstadoColetor>
      ) : bloqueada ? (
        <EstadoColetor icon={PackageCheck} titulo="Separação encerrada" descricao="Acompanhe a situação desta remessa na tela de detalhes.">
          {remessa.data?.remessa.status_wms === 'conferido' ? <FinalizarColetor remessaId={remessaId} status="conferido" /> : <Button onClick={voltarParaFila}>Voltar à fila</Button>}
        </EstadoColetor>
      ) : !lista.length ? (
        <EstadoColetor icon={ClipboardList} titulo="Esta remessa está sem itens" descricao="Os produtos aparecerão aqui quando estiverem disponíveis na remessa.">
          <Button variant="outline" onClick={() => void atualizarItens()}>Atualizar itens</Button>
        </EstadoColetor>
      ) : (
        <>
          <Card className="gap-2 p-3 sm:px-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold">Progresso da remessa</span>
              <span className="text-xs text-muted-foreground"><strong className="font-mono font-semibold text-foreground">{concluidos}/{lista.length}</strong> {lista.length === 1 ? 'item conferido' : 'itens conferidos'}</span>
            </div>
            <Progress value={concluidos} max={lista.length} aria-label="Progresso da remessa" aria-valuetext={`${concluidos} de ${lista.length} itens conferidos`} className="h-1.5" />
          </Card>

          {notificacao && (
            <div role={notificacao.tipo === 'erro' ? 'alert' : 'status'} className={`flex items-center gap-2 rounded-md px-3 py-2 text-xs ${notificacao.tipo === 'erro' ? 'bg-danger-bg text-danger-fg' : 'bg-success-bg text-success-fg'}`}>
              {notificacao.tipo === 'erro' ? <CircleAlert className="size-4 shrink-0" aria-hidden="true" /> : <Check className="size-4 shrink-0" aria-hidden="true" />}
              <span>{notificacao.texto}</span>
              {sincronizar && <Button variant="outline" size="sm" className="ml-auto shrink-0" onClick={() => void atualizarItens()}>Atualizar</Button>}
            </div>
          )}

          {item ? (
            <div className="grid items-start gap-3 sm:gap-4 lg:grid-cols-[1.12fr_1fr]">
              <ProdutoAtual key={`produto-${item.id}`} item={item} indice={lista.indexOf(item) + 1} />
              <PainelLeitura key={`leitor-${item.id}-${etapa}-${revisaoLeitor}`} item={item} ocupado={gravar.isPending} indisponivel={sincronizar}
                registrar={(registro) => executar({ itemId: item.id, registro, etapa, operacaoId: crypto.randomUUID() }, Number(item.qtd_coletada), item.qtd_conferida_zpl != null ? Number(item.qtd_conferida_zpl) : undefined)} />
            </div>
          ) : (
            <EstadoColetor icon={PackageCheck} titulo="Itens separados e conferidos" descricao="Registre a nota fiscal do Full para concluir a conferência.">
              <FinalizarColetor remessaId={remessaId} status="separando" />
            </EstadoColetor>
          )}

          <Card className="gap-0 p-0">
            <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-2 border-b px-3 sm:px-4">
              <h2 className="text-sm font-semibold">Roteiro da remessa</h2>
              {ultimoRegistro && <Button type="button" variant="ghost" size="sm" className="min-h-11 px-2 text-primary-strong" disabled={gravar.isPending || sincronizar}
                onClick={() => setDialogo('desfazer')}><Undo2 className="size-4" aria-hidden="true" /> Desfazer última confirmação</Button>}
            </div>
            <details className="group px-3 sm:px-4">
              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
                <span>{lista.length - concluidos} {lista.length - concluidos === 1 ? 'item pendente' : 'itens pendentes'}</span>
                <ChevronDown className="size-4 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <ol className="divide-y border-t pb-1">
                {lista.map((linha, indice) => (
                  <li key={linha.id}>
                    <button type="button" disabled={estaConferido(linha) || gravar.isPending} aria-current={item?.id === linha.id ? 'step' : undefined}
                      className="flex min-h-12 w-full items-center gap-3 rounded-md px-1 py-2 text-left enabled:hover:bg-muted/60"
                      onClick={() => { setItemAtivo(linha.id); setNotificacao(undefined); }}>
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs text-foreground">
                        {estaConferido(linha) ? <Check aria-label="Conferido" className="size-4 text-success-fg" /> : indice + 1}
                      </span>
                      <span className="min-w-0 flex-1 break-words"><span className="block text-sm font-medium">{exibicaoItem(linha)}</span><span className="font-mono text-xs text-muted-foreground">{linha.localizacoes?.[0]?.etiqueta || linha.bin || 'Sem localização'}</span></span>
                      {linha.status_item === 'erro' && <Badge variant="danger">Divergência</Badge>}
                      {item?.id === linha.id && <Badge variant="outline">Atual</Badge>}
                    </button>
                  </li>
                ))}
              </ol>
            </details>
          </Card>
        </>
      )}
      {dialogo === 'pausa' && (
        <ConfirmacaoColetor titulo="Pausar separação?" descricao="As confirmações feitas ficam salvas. Para continuar, reabra esta remessa na fila. Códigos digitados e etapas ainda em edição serão descartados."
          acao="Pausar e voltar à fila" confirmar={pausar} cancelar={() => setDialogo(null)} />
      )}
      {dialogo === 'desfazer' && ultimoRegistro && (
        <ConfirmacaoColetor titulo="Desfazer última confirmação?" descricao={`O item voltará para conferência com a quantidade anterior (${formatarQuantidade(ultimoRegistro.quantidadeAnterior)}).`}
          acao="Desfazer confirmação" confirmar={() => { setDialogo(null); void executar({ desfazer: ultimoRegistro }); }} cancelar={() => setDialogo(null)} />
      )}
    </div>
  );
}

function ProdutoAtual({ item, indice }: { item: ItemSeparacao; indice: number }) {
  const [imagemFalhou, setImagemFalhou] = useState(false);
  const unidade = item.modo_separacao === 'medida' ? 'm' : item.modo_separacao === 'kit' ? 'kit' : 'un.';
  const confirmada = Number(item.qtd_confirmada);
  const coletada = Number(item.qtd_coletada);
  const localizacoes = item.localizacoes ?? [];
  return (
    <Card className="gap-0 overflow-hidden p-0">
      <div className="grid grid-cols-[1fr_auto] items-start border-b bg-navigation-active text-navigation-active-foreground">
        <div className="flex min-w-0 items-start gap-2 px-3 py-3 sm:px-4">
          <MapPin className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-xs font-semibold">{localizacoes.length > 1 ? 'Localizações de coleta' : 'Localização de coleta'}</p>
            {localizacoes.length ? (
              <ul aria-label="Localizações em ordem de coleta" className="space-y-1">
                {localizacoes.map(({ etiqueta, disponivel }, index) => <li key={etiqueta} className="flex flex-wrap items-baseline gap-x-2">
                  <span className={`break-all font-mono font-semibold ${index === 0 ? 'text-xl leading-7' : 'text-sm'}`}>{etiqueta}</span>
                  {localizacoes.length > 1 && <span className="text-xs tabular-nums">{disponivel == null ? 'Saldo a conferir' : `${formatarQuantidade(disponivel)} disponível`}</span>}
                </li>)}
              </ul>
            ) : <p className={item.bin ? 'break-all font-mono text-xl font-bold leading-7' : 'text-sm font-medium leading-7'}>{item.bin || 'Sem localização'}</p>}
          </div>
        </div>
        <div className="border-l border-current/15 px-3 py-3 text-right sm:px-4">
          <p className="text-xs font-semibold">{item.codigo_etiqueta_ml ? 'Separado' : 'Coletado'}</p>
          <p className="whitespace-nowrap font-mono text-lg leading-7 tabular-nums"><strong>{formatarQuantidade(coletada)}</strong><span className="text-xs"> / {formatarQuantidade(confirmada)} {unidade}</span></p>
          {item.qtd_conferida_zpl != null && <p className="text-xs">Conferido: <strong>{formatarQuantidade(Number(item.qtd_conferida_zpl))}</strong></p>}
        </div>
      </div>
      <div className="flex min-w-0 gap-3 px-3 py-3 sm:gap-4 sm:p-4">
        <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted sm:size-20">
          {item.imagem_url && !imagemFalhou ? <img src={item.imagem_url} alt="" onError={() => setImagemFalhou(true)} className="size-full object-contain" /> : <Package className="size-6 text-muted-foreground" aria-hidden="true" />}
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">Item {indice} {item.modo_separacao === 'kit' ? '· Kit' : item.modo_separacao === 'medida' ? '· Por medida' : ''}</p>
          <h2 className="mt-0.5 text-base font-semibold leading-snug break-words sm:text-lg">{exibicaoItem(item)}</h2>
          {item.sku && <p className="mt-1 break-all font-mono text-xs text-muted-foreground">SKU {item.sku}</p>}
          {(item.codigo_etiqueta_ml || item.inventory_id || item.ean || item.mlb_id) && (
            <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
              {item.codigo_etiqueta_ml ? `Etiqueta ML ${item.codigo_etiqueta_ml}` : item.inventory_id ? `Etiqueta ${item.inventory_id}` : item.ean ? `EAN ${item.ean}` : item.mlb_id}
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}
