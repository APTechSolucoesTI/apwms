import * as React from 'react';
import { cn } from '@/lib/utils';

interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  className?: string;
}

export function Skeleton({ className = '', ...props }: SkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Carregando…"
      className={cn('animate-pulse rounded-md bg-muted', className)}
      {...props}
    />
  );
}
