import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MapPin, Ruler, Boxes, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const MODOS = [
  { value: 'unidade', label: 'Unidade', descricao: 'Pega o item na bin e confirma a quantidade.', icon: MapPin },
  { value: 'kit', label: 'Kit (composição)', descricao: 'Apita a caixa do kit e confere cada componente.', icon: Boxes },
  { value: 'medida', label: 'Por medida', descricao: 'Informa a metragem necessária e o motivo.', icon: Ruler },
] as const;

export function EditarProduto({
  produto,
  onSalvo,
}: {
  produto: any;
  onSalvo?: () => void;
}) {
  const queryClient = useQueryClient();
  const [localizacao, setLocalizacao] = useState(produto.localizacao_wms ?? '');
  const [modo, setModo] = useState<string>(produto.modo_separacao ?? 'unidade');
  const [orientacao, setOrientacao] = useState(produto.orientacao_medida ?? '');
  const [mensagem, setMensagem] = useState<string | null>(null);

  useEffect(() => {
    setLocalizacao(produto.localizacao_wms ?? '');
    setModo(produto.modo_separacao ?? 'unidade');
    setOrientacao(produto.orientacao_medida ?? '');
  }, [produto]);

  const salvar = useMutation({
    mutationFn: async () => {
      return api(`/api/produtos/${produto.id}`, {
        method: 'PATCH',
        body: {
          localizacao_wms: localizacao,
          modo_separacao: modo,
          orientacao_medida: modo === 'medida' ? orientacao : null,
        },
      });
    },
    onSuccess: () => {
      setMensagem('Salvo.');
      queryClient.invalidateQueries({ queryKey: ['produto', produto.id] });
      onSalvo?.();
    },
    onError: (error: any) => setMensagem(error?.message ?? 'Erro ao salvar.'),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Configuração de coleta</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="localizacao">Localização no WMS</Label>
          <Input
            id="localizacao"
            value={localizacao}
            onChange={(e) => setLocalizacao(e.target.value)}
            placeholder="Ex.: A-01-02"
          />
          <p className="text-xs text-muted-foreground">
            O Bling não permite mais de uma localização por produto. Aqui no WMS a localização é a
            fonte da verdade.
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Modo de separação</legend>
          <div className="grid gap-2">
            {MODOS.map((opcao) => {
              const Icon = opcao.icon;
              const ativo = modo === opcao.value;
              return (
                <button
                  key={opcao.value}
                  type="button"
                  onClick={() => setModo(opcao.value)}
                  className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                    ativo ? 'border-primary bg-accent' : 'border-border hover:bg-muted/60'
                  }`}
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>
                    <span className="block text-sm font-medium">{opcao.label}</span>
                    <span className="block text-xs text-muted-foreground">{opcao.descricao}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {modo === 'medida' && (
          <div className="space-y-2">
            <Label htmlFor="orientacao">Orientação para o coletor</Label>
            <Input
              id="orientacao"
              value={orientacao}
              onChange={(e) => setOrientacao(e.target.value)}
              placeholder="Ex.: corte a peça conforme o pedido do cliente"
            />
          </div>
        )}

        <div className="flex items-center gap-3">
          <Button onClick={() => salvar.mutate()} disabled={salvar.isPending}>
            <Save className="size-4" aria-hidden="true" />
            Salvar
          </Button>
          {mensagem && <span className="text-xs text-muted-foreground">{mensagem}</span>}
        </div>
      </CardContent>
    </Card>
  );
}
