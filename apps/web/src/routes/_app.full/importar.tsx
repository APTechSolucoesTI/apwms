import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/_app/full/importar')({
  beforeLoad: () => {
    throw redirect({ to: '/full', replace: true });
  },
});
