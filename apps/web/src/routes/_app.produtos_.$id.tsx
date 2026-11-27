import { createFileRoute, Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EditarProduto } from '@/components/produtos/editar-produto';

export const Route = createFileRoute('/_app/produtos_/$id')({
  component: ProdutoDetalhePage,
});

function ProdutoDetalhePage() {
  const { id } = useParams({ from: '/_app/produtos_/$id' });
  const { data: produto, isPending } = useQuery({
    queryKey: ['produto', id],
    queryFn: async () => api<any>(`/api/produtos/${id}`),
  });
  const { data: estrutura, isPending: estruturaPending } = useQuery({
    queryKey: ['produto-estrutura', id],
    queryFn: async () => api<any>(`/api/produtos/${id}/estrutura`),
    enabled: !isPending,
  });

  if (isPending) return <div className="py-20 text-center">Carregando…</div>;
  if (!produto) return <div className="py-20 text-center">Produto não encontrado.</div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Link to="/produtos">
          <Button variant="outline" size="sm">← Voltar</Button>
        </Link>
        <div className="flex gap-2">
          <Button variant="outline" size="sm">Editar</Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <Card className="md:col-span-3">
          <CardHeader>
            <CardTitle>{produto.nome}</CardTitle>
            <div className="flex gap-2 mt-2">
              <Badge variant={produto.situacao === 'A' ? 'success' : 'danger'}>{produto.situacao === 'A' ? 'Ativo' : 'Inativo'}</Badge>
              <Badge variant="outline">{produto.formato === 'E' ? 'Kit' : produto.formato === 'V' ? 'Variação' : 'Simples'}</Badge>
            </div>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">SKU</dt>
                <dd className="font-mono">{produto.codigo}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Tipo</dt>
                <dd>{produto.tipo}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Unidade</dt>
                <dd>{produto.unidade}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">GTIN/EAN</dt>
                <dd>{produto.gtin}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Preço</dt>
                <dd>{Number(produto.preco ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">NCM</dt>
                <dd>{produto.ncm}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Localização WMS</dt>
                <dd className="font-mono">{produto.localizacao_wms || 'Não definida'}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Saldo Físico</dt>
                <dd>{Number(produto.saldo_fisico ?? 0).toLocaleString('pt-BR')}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Saldo Virtual</dt>
                <dd>{Number(produto.saldo_virtual ?? 0).toLocaleString('pt-BR')}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        {produto.formato === 'E' && (
          <Card>
            <CardHeader>
              <CardTitle>Composição (Kit)</CardTitle>
            </CardHeader>
            <CardContent>
              {estruturaPending ? (
                <div className="h-32 flex items-center justify-center"><span className="animate-pulse rounded-full bg-muted w-8 h-8"></span></div>
              ) : (
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground border-b border-border">
                      <th className="pb-3">SKU</th>
                      <th className="pb-3">Nome</th>
                      <th className="pb-3 text-right">Qtd</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(estrutura?.componentes ?? []).map((c: any) => {
                      const p = estrutura?.produtos?.find((pp: any) => pp.id === c.componente_id || pp.id === c.produto?.id);
                      return (
                        <tr key={c.componente_id ?? c.produto?.id} className="border-b border-border">
                          <td className="py-2 font-mono text-xs">{p?.codigo || '—'}</td>
                          <td className="py-2">{p?.nome || '—'}</td>
                          <td className="py-2 text-right">{c.quantidade}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <EditarProduto produto={produto} />
    </div>
  );
}
