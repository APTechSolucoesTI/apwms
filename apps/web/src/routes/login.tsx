import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ApiError, api } from '@/lib/api';
import { BrandMark } from '@/components/layout/brand-mark';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from '@/components/ui/card';

const schema = z.object({
  email: z.string().email('Informe um e-mail válido.'),
  senha: z.string().min(6, 'A senha precisa ter ao menos 6 caracteres.'),
});

export const Route = createFileRoute('/login')({
  component: LoginPage,
});

function LoginPage() {
  const navigate = useNavigate();
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', senha: '' },
  });
  const { errors, isSubmitting } = form.formState;

  async function onSubmit(values: z.infer<typeof schema>) {
    try {
      await api('/auth/login', { method: 'POST', body: values });
      const coletorAndroid = navigator.userAgent.includes('APWmsCollector/1.0');
      await navigate({ to: coletorAndroid ? '/coletor' : '/dashboard', replace: true });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        form.setError('senha', { message: 'E-mail ou senha inválidos.' }, { shouldFocus: true });
      } else {
        form.setError('root', { message: 'Não foi possível entrar. Tente novamente.' });
      }
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm shadow-card">
        <CardHeader className="gap-2 p-6">
          <BrandMark className="mb-2 size-11" />
          <h1 className="text-3xl font-bold tracking-tight">WMS Nadel</h1>
          <CardDescription>Entre para acessar o estoque e as remessas Full.</CardDescription>
        </CardHeader>
        <form noValidate onSubmit={form.handleSubmit(onSubmit)}>
          <CardContent className="space-y-4 px-6">
            <div className="space-y-1">
              <Label htmlFor="email">E-mail</Label>
              <Input id="email" type="email" autoComplete="username" required {...form.register('email')}
                aria-invalid={!!errors.email} aria-describedby={errors.email ? 'email-error' : undefined} />
              {errors.email && <p id="email-error" className="text-sm text-danger-fg" role="alert">{errors.email.message}</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="senha">Senha</Label>
              <Input id="senha" type="password" autoComplete="current-password" required {...form.register('senha')}
                aria-invalid={!!errors.senha} aria-describedby={errors.senha ? 'senha-error' : undefined} />
              {errors.senha && <p id="senha-error" className="text-sm text-danger-fg" role="alert">{errors.senha.message}</p>}
            </div>
            {errors.root && <p className="text-sm text-danger-fg" role="alert">{errors.root.message}</p>}
          </CardContent>
          <CardFooter className="px-6 pb-6">
            <Button type="submit" className="min-h-11 w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Entrando…' : 'Entrar'}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}
