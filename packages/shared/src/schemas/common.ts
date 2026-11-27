import { z } from 'zod';
import type { PageSize } from '../constants.js';

export const uuidSchema = z.uuid();

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().optional(),
  sort: z.string().optional(),
  direction: z.enum(['asc', 'desc']).default('asc'),
});

export type PaginationInput = z.infer<typeof paginationSchema>;

export type ListQuery = {
  page: number;
  pageSize: PageSize;
  search?: string;
  sort?: { key: string; direction: 'asc' | 'desc' };
  filters: Record<string, string[]>;
};

export type ListResult<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
