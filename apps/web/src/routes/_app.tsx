import { createFileRoute, redirect } from '@tanstack/react-router';
import { AppShell } from '@/components/layout/app-shell';
import { ApiError } from '@/lib/api';
import { meQuery } from '@/lib/auth';

export const Route = createFileRoute('/_app')({
  beforeLoad: async () => {
    try {
      await meQuery.queryFn();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw redirect({ to: '/login' });
      throw error;
    }
  },
  component: AppShell,
});
