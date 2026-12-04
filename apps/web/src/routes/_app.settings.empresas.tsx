import { useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { EMPRESA_PAPEIS, PAPEL_LABELS } from '@wms/shared';
import { z } from 'zod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeading } from '@/components/layout/page-heading';
import { api } from '@/lib/api';
import { empresasAcessiveisQuery, meQuery } from '@/lib/auth';

type Empresa = { id: string; nome: string; slug: string; razao_social: string | null; cnpj: string | null; logo_url: string | null; ativo: boolean };
type Papel = (typeof EMPRESA_PAPEIS)[number];
type Usuario = { id: string; nome: string; email: string; ativo: boolean; papel: Papel };

const empresaForm = z.object({
  nome: z.string().trim().min(2, 'Informe o nome.').max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use letras minúsculas, números e hífens.').max(80),
  razao_social: z.string().trim().max(160),
  cnpj: z.string().trim().refine((valor) => !valor || /^\d{14}$/.test(valor.replace(/[.\s/-]/g, '')), 'Informe 14 dígitos.'),
  logo_url: z.union([z.literal(''), z.url({ protocol: /^https$/ })]).optional().transform((valor) => valor ?? ''),
  ativo: z.boolean(),
});
const acessoForm = z.object({
  email: z.email('Informe um e-mail válido.'),
  papel: z.enum(EMPRESA_PAPEIS),
  nome: z.string().trim().max(120),
  senha: z.union([z.literal(''), z.string().min(12, 'Use pelo menos 12 caracteres.').max(128)]),
});
const seletor = 'min-h-11 rounded-md border border-input bg-background px-2 text-sm lg:min-h-9';
const mensagemErro = (erro: unknown) => erro instanceof Error ? erro.message : 'Não foi possível concluir. Tente novamente.';

export const Route = createFileRoute('/_app/settings/empresas')({ component: EmpresasPage });

function EmpresasPage() {
  const { data: me } = useQuery(meQuery);
  const query = useQuery({ queryKey: ['empresas-admin'], queryFn: () => api<Empresa[]>('/empresas'), enabled: me?.papel === 'admin' });
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const selecionada = query.data?.find((empresa) => empresa.id === (escolhida ?? me?.empresa_id));

  return (
    <div className="space-y-5">
      <PageHeading title="Empresas e usuários" description="Gerencie os dados e os perfis de acesso de cada empresa." />
      {me && me.papel !== 'admin' && <p role="alert">Você precisa de um perfil administrativo para acessar esta página.</p>}
      {query.isLoading && <p role="status">Carregando empresas…</p>}
      {query.isError && <p role="alert">{mensagemErro(query.error)} <Button variant="outline" onClick={() => void query.refetch()}>Tentar novamente</Button></p>}
      {me?.papel === 'admin' && query.data && (
        <div className="grid gap-4 xl:grid-cols-[minmax(17rem,24rem)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle>Empresas</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="empresa-administrada">Empresa administrada</Label>
                <select id="empresa-administrada" value={selecionada?.id ?? ''} onChange={(event) => setEscolhida(event.currentTarget.value)} className={`${seletor} w-full`}>
                  <option value="">Nova empresa</option>
                  {query.data.map((empresa) => <option key={empresa.id} value={empresa.id}>{empresa.nome}{empresa.ativo ? '' : ' · Inativa'}</option>)}
                </select>
              </div>
              <EmpresaForm key={selecionada?.id ?? 'nova'} empresa={selecionada} atual={me.empresa_id} onSave={setEscolhida} />
              {selecionada?.id === me.empresa_id && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" asChild><Link to="/settings/integracao">Integrações e webhooks</Link></Button>
                  <Button variant="outline" asChild><Link to="/settings/impressoras">Impressoras</Link></Button>
                </div>
              )}
            </CardContent>
          </Card>
          {selecionada && <UsuariosEmpresa key={selecionada.id} empresa={selecionada} quemSou={me.id} />}
        </div>
      )}
    </div>
  );
}

function EmpresaForm({ empresa, atual, onSave }: { empresa: Empresa | undefined; atual: string; onSave: (id: string) => void }) {
  const client = useQueryClient();
  const form = useForm<z.input<typeof empresaForm>, unknown, z.output<typeof empresaForm>>({
    resolver: zodResolver(empresaForm),
    defaultValues: { nome: empresa?.nome ?? '', slug: empresa?.slug ?? '', razao_social: empresa?.razao_social ?? '', cnpj: empresa?.cnpj ?? '', logo_url: empresa?.logo_url ?? '', ativo: empresa?.ativo ?? true },
  });
  const { errors, isSubmitting, isSubmitSuccessful } = form.formState;
  const campos = [
    { name: 'nome', label: 'Nome da empresa' }, { name: 'slug', label: 'Identificação' },
    { name: 'razao_social', label: 'Razão social' }, { name: 'cnpj', label: 'CNPJ' }, { name: 'logo_url', label: 'URL do logo (HTTPS)' },
  ] as const;
  async function salvar({ slug, ativo, ...dados }: z.output<typeof empresaForm>) {
    const normalizados = { ...dados, razao_social: dados.razao_social || null, cnpj: dados.cnpj.replace(/\D/g, '') || null, logo_url: dados.logo_url || null };
    try {
      const salva = await api<Empresa>(empresa ? `/empresas/${empresa.id}` : '/empresas', {
        method: empresa ? 'PATCH' : 'POST', body: empresa ? { ...normalizados, ativo } : { ...normalizados, slug },
      });
      await Promise.all([client.invalidateQueries({ queryKey: ['empresas-admin'] }), client.invalidateQueries({ queryKey: empresasAcessiveisQuery.queryKey })]);
      onSave(salva.id);
    } catch (erro) {
      form.setError('root', { message: mensagemErro(erro) });
    }
  }
  return (
    <form noValidate className="space-y-3" onSubmit={form.handleSubmit(salvar)}>
      {campos.map(({ name, label }) => (
        <div key={name} className="space-y-1">
          <Label htmlFor={`empresa-${name}`}>{label}</Label>
          <Input id={`empresa-${name}`} readOnly={Boolean(empresa && name === 'slug')} aria-invalid={!!errors[name]} aria-describedby={errors[name] ? `erro-${name}` : undefined} {...form.register(name)} />
          {errors[name] && <p id={`erro-${name}`} role="alert" className="text-xs text-danger-fg">{errors[name].message}</p>}
        </div>
      ))}
      {empresa && <Label className="flex min-h-9 items-center gap-2"><input type="checkbox" aria-disabled={empresa.id === atual} {...form.register('ativo')} onClick={(event) => { if (empresa.id === atual) event.preventDefault(); }} /> Empresa ativa</Label>}
      {empresa?.id === atual && <p className="text-xs text-muted-foreground">Para desativar esta empresa, selecione outra no cabeçalho.</p>}
      {errors.root && <p role="alert" className="text-sm text-danger-fg">{errors.root.message}</p>}
      {isSubmitSuccessful && !errors.root && <p role="status" className="text-xs text-muted-foreground">Alterações salvas.</p>}
      <Button type="submit" disabled={isSubmitting}>{isSubmitting ? 'Salvando…' : empresa ? 'Salvar dados' : 'Criar empresa'}</Button>
    </form>
  );
}

function UsuariosEmpresa({ empresa, quemSou }: { empresa: Empresa; quemSou: string }) {
  const client = useQueryClient();
  const queryKey = ['empresa-usuarios', empresa.id] as const;
  const endpoint = `/empresas/${empresa.id}/usuarios`;
  const lista = useQuery({ queryKey, queryFn: () => api<Usuario[]>(endpoint) });
  const [revogar, setRevogar] = useState<string | null>(null);
  const form = useForm<z.infer<typeof acessoForm>>({ resolver: zodResolver(acessoForm), defaultValues: { email: '', papel: 'operador', nome: '', senha: '' } });
  const { errors, isSubmitting } = form.formState;
  const editar = useMutation({
    mutationFn: (mudanca: { id: string; papel?: Papel }) => api(`${endpoint}/${mudanca.id}`, { method: mudanca.papel ? 'PATCH' : 'DELETE', body: mudanca.papel ? { papel: mudanca.papel } : undefined }),
    onSuccess: () => { setRevogar(null); return client.invalidateQueries({ queryKey }); },
  });
  async function vincular({ email, papel, nome, senha }: z.infer<typeof acessoForm>) {
    try {
      await api(endpoint, { method: 'POST', body: { email, papel, nome: nome || undefined, senha: senha || undefined } });
      form.reset();
      await client.invalidateQueries({ queryKey });
    } catch (erro) { form.setError('root', { message: mensagemErro(erro) }); }
  }
  return (
    <Card>
      <CardHeader><CardTitle>Usuários de {empresa.nome}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {lista.isPending && <p role="status">Carregando usuários…</p>}
        {lista.isError && <p role="alert">{mensagemErro(lista.error)} <Button variant="outline" onClick={() => void lista.refetch()}>Tentar novamente</Button></p>}
        {lista.data?.length === 0 && <p className="text-sm text-muted-foreground">Nenhum usuário vinculado.</p>}
        {lista.data && <ul className="divide-y rounded-md border">
          {lista.data.map((usuario) => (
            <li key={usuario.id} className="flex flex-wrap items-center gap-2 p-3">
              <div className="min-w-40 flex-1 break-words">
                <p className="text-sm font-medium">{usuario.nome} {usuario.id === quemSou && <Badge>Você</Badge>}</p>
                <p className="text-xs text-muted-foreground">{usuario.email}{usuario.ativo ? '' : ' · Inativo'}</p>
              </div>
              {revogar === usuario.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">Revogar acesso a esta empresa?</span>
                  <Button size="sm" variant="destructive" disabled={editar.isPending} onClick={() => editar.mutate({ id: usuario.id })}>Revogar</Button>
                  <Button size="sm" variant="ghost" onClick={() => setRevogar(null)}>Cancelar</Button>
                </div>
              ) : <>
                <select aria-label={`Perfil de ${usuario.nome}`} className={seletor} value={usuario.papel} disabled={editar.isPending || usuario.id === quemSou} onChange={(event) => editar.mutate({ id: usuario.id, papel: z.enum(EMPRESA_PAPEIS).parse(event.currentTarget.value) })}>
                  {EMPRESA_PAPEIS.map((papel) => <option key={papel} value={papel}>{PAPEL_LABELS[papel]}</option>)}
                </select>
                {usuario.id !== quemSou && <Button size="sm" variant="ghost" disabled={editar.isPending} onClick={() => setRevogar(usuario.id)}>Remover acesso</Button>}
              </>}
            </li>
          ))}
        </ul>}
        {editar.isError && <p role="alert" className="text-sm text-danger-fg">{mensagemErro(editar.error)}</p>}

        <form noValidate className="space-y-3 border-t pt-4" onSubmit={form.handleSubmit(vincular)}>
          <h2 className="font-semibold">Vincular usuário</h2>
          <p className="text-xs text-muted-foreground">Uma conta existente mantém seu login. Para uma conta nova, informe o nome e a senha inicial.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="usuario-email">E-mail</Label><Input id="usuario-email" type="email" aria-invalid={!!errors.email} aria-describedby={errors.email ? 'erro-usuario-email' : undefined} {...form.register('email')} />{errors.email && <p id="erro-usuario-email" role="alert" className="text-xs text-danger-fg">{errors.email.message}</p>}</div>
            <div className="space-y-1"><Label htmlFor="usuario-papel">Perfil nesta empresa</Label><select id="usuario-papel" className={`${seletor} w-full`} {...form.register('papel')}>{EMPRESA_PAPEIS.map((papel) => <option key={papel} value={papel}>{PAPEL_LABELS[papel]}</option>)}</select></div>
            <div className="space-y-1"><Label htmlFor="usuario-nome">Nome para nova conta</Label><Input id="usuario-nome" aria-invalid={!!errors.nome} aria-describedby={errors.nome ? 'erro-usuario-nome' : undefined} {...form.register('nome')} />{errors.nome && <p id="erro-usuario-nome" role="alert" className="text-xs text-danger-fg">{errors.nome.message}</p>}</div>
            <div className="space-y-1"><Label htmlFor="usuario-senha">Senha inicial</Label><Input id="usuario-senha" type="password" autoComplete="new-password" aria-invalid={!!errors.senha} aria-describedby={errors.senha ? 'erro-usuario-senha' : undefined} {...form.register('senha')} />{errors.senha && <p id="erro-usuario-senha" role="alert" className="text-xs text-danger-fg">{errors.senha.message}</p>}</div>
          </div>
          {errors.root && <p role="alert" className="text-sm text-danger-fg">{errors.root.message}</p>}
          <Button type="submit" disabled={isSubmitting}>{isSubmitting ? 'Vinculando…' : 'Vincular usuário'}</Button>
        </form>
      </CardContent>
    </Card>
  );
}
