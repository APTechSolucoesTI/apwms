import * as React from 'react';
import { cn } from '@/lib/utils';

interface ScrollAreaProps extends React.HTMLAttributes<HTMLDivElement> {
  viewportRef?: React.Ref<HTMLDivElement>;
}

/** Área de rolagem simples; evita a dependência de radix-ui neste projeto. */
export function ScrollArea({ className, children, ...props }: ScrollAreaProps) {
  return (
    <div className={cn('relative overflow-hidden', className)} {...props}>
      <div className="size-full overflow-auto">{children}</div>
    </div>
  );
}
