import { Warehouse } from 'lucide-react';
import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn('brand-mark grid size-9 shrink-0 place-items-center rounded-md', className)}>
      <Warehouse className="size-5" />
    </span>
  );
}
