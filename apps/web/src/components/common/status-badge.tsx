import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { CheckCircle2, Clock, Hourglass, Inbox, UserCheck, AlarmClock, CircleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';

const statusStyles: Record<string, { variant: BadgeVariant; label: string; icon: typeof Clock }> = {
  rascunho: { variant: 'neutral', label: 'Rascunho', icon: Clock },
  separando: { variant: 'info', label: 'Separando', icon: UserCheck },
  conferido: { variant: 'success', label: 'Conferido', icon: CheckCircle2 },
  nf_emitida: { variant: 'warning', label: 'NF Emitida', icon: Clock },
  enviado: { variant: 'success', label: 'Enviado', icon: CheckCircle2 },
  concluido: { variant: 'success', label: 'Concluído', icon: CheckCircle2 },
  pendente: { variant: 'neutral', label: 'Pendente', icon: Clock },
  coletado: { variant: 'info', label: 'Coletado', icon: Inbox },
  erro: { variant: 'danger', label: 'Erro', icon: CircleAlert },
  fora_sla: { variant: 'danger', label: 'Fora do SLA', icon: AlarmClock },
};

const padrao = statusStyles.pendente!;

export function StatusBadge({ status, className }: { status?: string; className?: string }) {
  const style = (status && statusStyles[status]) || padrao;
  const Icon = style.icon;
  return (
    <Badge variant={style.variant} className={cn('gap-1.5', className)}>
      <Icon className="size-3.5" aria-hidden="true" />
      {style.label}
    </Badge>
  );
}

export const STATUS_LABELS: Record<string, string> = {
  rascunho: 'Rascunho',
  separando: 'Separando',
  conferido: 'Conferido',
  nf_emitida: 'NF Emitida',
  enviado: 'Enviado',
  concluido: 'Concluído',
  pendente: 'Pendente',
  coletado: 'Coletado',
  erro: 'Erro',
};
