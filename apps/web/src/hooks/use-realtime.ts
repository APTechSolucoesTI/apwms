import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';

let socket: Socket | null = null;

export function encerrarSocket() {
  socket?.disconnect();
  socket = null;
}

/** Conexão Socket.IO compartilhada, autenticada pelo cookie de sessão. */
export function useSocket(): Socket | null {
  const ref = useRef<Socket | null>(null);
  useEffect(() => {
    if (!socket) socket = io({ withCredentials: true, autoConnect: true });
    ref.current = socket;
    return () => {
      ref.current = null;
    };
  }, []);
  return ref.current;
}

/**
 * Invalida as consultas afetadas quando o servidor avisa que algo mudou.
 * Mantém o painel e o coletor em sincronia sem recarregar a página.
 */
export function useRealtimeInvalidation() {
  const queryClient = useQueryClient();
  const socket = useSocket();

  useEffect(() => {
    if (!socket) return;
    const invalidarProdutos = () => queryClient.invalidateQueries({ queryKey: ['produtos'] });
    const invalidarRemessas = () => {
      queryClient.invalidateQueries({ queryKey: ['remessas-full'] });
      queryClient.invalidateQueries({ queryKey: ['remessa'] });
      queryClient.invalidateQueries({ queryKey: ['separacao-itens'] });
    };
    const invalidarBling = () => {
      queryClient.invalidateQueries({ queryKey: ['integracao-bling'] });
      queryClient.invalidateQueries({ queryKey: ['produtos'] });
    };
    const invalidarMl = () => {
      queryClient.invalidateQueries({ queryKey: ['integracao-ml'] });
      queryClient.invalidateQueries({ queryKey: ['sincronizacoes-ml'] });
      queryClient.invalidateQueries({ queryKey: ['remessas-full'] });
    };

    socket.on('separacao:item-conferido', invalidarRemessas);
    socket.on('separacao:progresso', invalidarRemessas);
    socket.on('remessa:atualizada', invalidarRemessas);
    socket.on('produto:atualizado', invalidarProdutos);
    socket.on('estoque:atualizado', invalidarProdutos);
    socket.on('sync:bling', invalidarBling);
    socket.on('sync:ml', invalidarMl);

    return () => {
      socket.off('separacao:item-conferido', invalidarRemessas);
      socket.off('separacao:progresso', invalidarRemessas);
      socket.off('remessa:atualizada', invalidarRemessas);
      socket.off('produto:atualizado', invalidarProdutos);
      socket.off('estoque:atualizado', invalidarProdutos);
      socket.off('sync:bling', invalidarBling);
      socket.off('sync:ml', invalidarMl);
    };
  }, [socket, queryClient]);
}
