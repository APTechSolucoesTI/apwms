import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { meQuery } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function FinalizarColetor({ remessaId, status }: { remessaId: string; status: 'separando' | 'conferido' }) {
  const [nf, setNf] = useState('');
  const usuario = useQuery(meQuery);
  const cache = useQueryClient();
  const concluir = status === 'conferido';
  const salvar = useMutation({
    mutationFn: () => api(`/api/separacao/remessa/${remessaId}/${concluir ? 'concluir' : 'conferir-final'}`, {
      method: 'POST', body: concluir ? undefined : { nf_numero: nf.trim() },
    }),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['remessa', remessaId] }),
        cache.invalidateQueries({ queryKey: ['remessas-full'] }),
      ]);
    },
  });

  if (concluir && usuario.data?.papel !== 'admin') return <p>A conferência foi registrada. A finalização está disponível para o administrador desta empresa.</p>;
  return (
    <form className="mx-auto w-full max-w-xs space-y-3 text-left" onSubmit={event => { event.preventDefault(); if (!salvar.isPending && (concluir || nf.trim())) salvar.mutate(); }}>
      {!concluir && <div className="space-y-1"><Label htmlFor="coletor-nf">Número da nota fiscal</Label><Input id="coletor-nf" value={nf} onChange={event => setNf(event.target.value)} maxLength={60} disabled={salvar.isPending} required /></div>}
      {salvar.error && <p role="alert" className="text-sm text-danger-fg">{salvar.error.message}</p>}
      <Button type="submit" className="min-h-11 w-full" disabled={salvar.isPending || (!concluir && !nf.trim())}>
        {salvar.isPending ? 'Salvando…' : concluir ? 'Concluir remessa' : 'Confirmar conferência'}
      </Button>
    </form>
  );
}
