export type ServerEvents = {
  'produto:atualizado': { produto_id: string; codigo: string };
  'estoque:atualizado': { produto_id: string; saldo_fisico: number; saldo_virtual: number };
  'remessa:atualizada': { remessa_id: string; status_wms: string };
  'separacao:item-conferido': { remessa_id: string; item_id: string; ok: boolean };
  'separacao:concluida': { remessa_id: string };
  'notificacao:nova': { usuario_id: string; titulo: string; corpo: string };
  'caixas:alteradas': Record<string, never>;
};

export type SocketAck = { ok: true } | { error: string };

export type ClientEvents = {
  'remessa:join': { remessa_id: string };
  'remessa:leave': { remessa_id: string };
  'usuario:join': { usuario_id: string };
  'usuario:leave': { usuario_id: string };
};
