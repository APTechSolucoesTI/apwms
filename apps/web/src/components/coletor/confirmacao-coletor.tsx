import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

export function ConfirmacaoColetor({ titulo, descricao, acao, confirmar, cancelar, children, alerta }: {
  titulo: string;
  descricao: string;
  acao: string;
  confirmar: () => void;
  cancelar: () => void;
  children?: ReactNode;
  alerta?: boolean;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const voltar = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const elemento = dialog.current;
    if (!elemento) return;
    elemento.showModal();
    voltar.current?.focus();
    return () => { elemento.close(); };
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={`${id}-titulo`} aria-describedby={`${id}-descricao`}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md space-y-4 rounded-xl border bg-card p-5 text-card-foreground shadow-card backdrop:bg-foreground/35 sm:p-6 dark:backdrop:bg-background/80"
      onCancel={(event) => { event.preventDefault(); cancelar(); }}>
      <div className="space-y-2">
        <h2 id={`${id}-titulo`} className="text-xl font-semibold">{titulo}</h2>
        <p id={`${id}-descricao`} className="text-sm text-muted-foreground">{descricao}</p>
      </div>
      {children}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Button ref={voltar} type="button" variant="outline" className="flex-1 sm:flex-initial" onClick={cancelar}>Cancelar</Button>
        <Button type="button" variant={alerta ? 'destructive' : 'default'} className="flex-1 sm:flex-initial" onClick={confirmar}>{acao}</Button>
      </div>
    </dialog>
  );
}
