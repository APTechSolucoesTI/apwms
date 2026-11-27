import { createFileRoute, Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export const Route = createFileRoute('/_app/full/importar')({
  component: ImportarPage,
});

function ImportarPage() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Link to="/full">
          <Button variant="outline" size="sm">← Voltar</Button>
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Importar remessas do ML</h1>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Importar do Mercado Livre</CardTitle>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Busca as remessas Full do Mercado Livre e as traz para o WMS, com itens, volumes e etiquetas.
            </p>
          </CardContent>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <p className="text-sm">
              A importação exige que a integração do Mercado Livre esteja configurada em
              <a className="text-primary underline" href="/_app/settings/integracao">Configurações &gt; Integrações</a>.
            </p>
            <Button onClick={() => alert('Importação via API ML será implementada na próxima etapa.')}>
              Importar remessas
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
