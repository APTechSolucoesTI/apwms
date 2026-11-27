import { createFileRoute, redirect } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';

const schema = z.object({
  email: z.string().email('Informe um e-mail válido.'),
  senha: z.string().min(6, 'A senha precisa ter ao menos 6 caracteres.'),
});

export const Route = createFileRoute('/login')({
  component: LoginPage,
});

function LoginPage() {
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', senha: '' },
  });

  async function onSubmit(values: z.infer<typeof schema>) {
    try {
      await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(values),
        credentials: 'same-origin',
      });
      window.location.replace('/_app/dashboard');
    } catch {
      form.setError('senha', { message: 'E-mail ou senha inválidos.' });
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md shadow-card">
        <CardHeader>
          <CardTitle>WMS Nadel</CardTitle>
          <CardDescription>Separação e envio Full — Mercado Livre</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
            <Label>E-mail</Label>
            <Input {...form.register('email')} placeholder="seu@email.com" />
            <Label>Senha</Label>
            <Input {...form.register('senha')} type="password" />
            <p className="text-xs text-muted-foreground">
              Exemplo: admin / admin123 (usuário padrão de desenvolvimento).
            </p>
          </form>
        </CardContent>
        <CardFooter>
          <Button type="submit" className="w-full" disabled={!form.formState.isValid}>
            Entrar
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
