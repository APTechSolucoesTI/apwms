import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

export function EstadoColetor({ icon: Icon, titulo, descricao, erro, children }: {
  icon: LucideIcon;
  titulo: string;
  descricao: string;
  erro?: boolean;
  children?: ReactNode;
}) {
  return (
    <Card className="items-start gap-3 p-5 sm:p-7" role={erro ? 'alert' : undefined}>
      <span className={erro ? 'rounded-lg bg-danger-bg p-3 text-danger-fg' : 'rounded-lg bg-navigation-active p-3 text-navigation-active-foreground'}>
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">{titulo}</h2>
        <p className="text-sm text-muted-foreground">{descricao}</p>
      </div>
      {children}
    </Card>
  );
}

export function CarregandoColetor({ mensagem }: { mensagem: string }) {
  return (
    <Card role="status" className="gap-3 p-5">
      <span className="text-sm font-medium text-muted-foreground">{mensagem}</span>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </Card>
  );
}
