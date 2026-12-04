import { Link, Outlet, useNavigate, useLocation } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, limparEmpresaDaPagina } from '@/lib/api';
import { empresasAcessiveisQuery, meQuery, SESSAO_CANAL } from '@/lib/auth';
import {
  ChevronRight, LayoutDashboard, Package, Warehouse, Truck, ScanLine,
  Settings, LogOut, Menu, X, PanelLeftClose, PanelLeftOpen, Moon, Sun, Building2, Printer,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { encerrarSocket, useRealtimeInvalidation } from '@/hooks/use-realtime';
import { BrandMark } from './brand-mark';
import { useTheme } from './theme-provider';

const navigation = [
  { to: '/dashboard', label: 'Visão geral', icon: LayoutDashboard },
  { to: '/produtos', label: 'Produtos', icon: Package },
  { to: '/estoque', label: 'Estoque físico', icon: Warehouse },
  { to: '/full', label: 'Remessas Full', icon: Truck },
  { to: '/coletor', label: 'Coletor', icon: ScanLine },
  { to: '/settings/integracao', label: 'Integrações', icon: Settings },
  { to: '/settings/impressoras', label: 'Impressoras', icon: Printer, admin: true },
  { to: '/settings/empresas', label: 'Empresas e usuários', icon: Building2, admin: true },
] as const;

function Navigation({ compact = false, admin = false, onNavigate }: { compact?: boolean; admin?: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Menu principal" className="grid gap-1">
      {navigation.filter((item) => !('admin' in item) || admin).map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          aria-label={compact ? label : undefined}
          title={compact ? label : undefined}
          onClick={onNavigate}
          className={`flex min-h-11 min-w-0 items-center gap-3 rounded-md font-medium text-sidebar-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus lg:min-h-9 ${
            compact ? 'justify-center' : 'px-3'
          }`}
          activeProps={{ className: 'bg-navigation-active font-semibold text-navigation-active-foreground hover:bg-navigation-active' }}
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {!compact && <span>{label}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [trocandoEmpresa, setTrocandoEmpresa] = useState(false);
  const mobileToggle = useRef<HTMLButtonElement>(null);
  const canalSessao = useRef<BroadcastChannel | null>(null);
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: empresas, isError: erroEmpresas, refetch: buscarEmpresas } = useQuery(empresasAcessiveisQuery);
  const empresa = empresas?.find(({ id }) => id === me?.empresa_id);
  const admin = me?.papel === 'admin';
  const navigate = useNavigate();
  const pathname = useLocation({ select: ({ pathname }) => pathname });
  const current = navigation.find(({ to }) => pathname === to || pathname.startsWith(`${to}/`));
  const { theme, setTheme } = useTheme();
  const dark = theme === 'system'
    ? document.documentElement.classList.contains('dark')
    : theme === 'dark';
  const ThemeIcon = dark ? Sun : Moon;
  useRealtimeInvalidation();

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const canal = new BroadcastChannel(SESSAO_CANAL);
    canalSessao.current = canal;
    canal.onmessage = (event) => {
      if (event.data !== 'empresa-alterada' && event.data !== 'logout') return;
      encerrarSocket();
      queryClient.clear();
      window.location.replace(event.data === 'logout' ? '/login' : '/dashboard');
    };
    return () => { canalSessao.current = null; canal.close(); };
  }, [queryClient]);

  async function trocarEmpresa(empresaId: string) {
    if (trocandoEmpresa || empresaId === me?.empresa_id) return;
    setTrocandoEmpresa(true);
    try {
      await queryClient.cancelQueries();
      await api('/auth/empresa', { method: 'POST', body: { empresaId } });
      encerrarSocket();
      queryClient.clear();
      canalSessao.current?.postMessage('empresa-alterada');
      window.location.replace(pathname === '/coletor' ? '/coletor' : '/dashboard');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível trocar de empresa.');
      setTrocandoEmpresa(false);
    }
  }

  async function signOut() {
    setSigningOut(true);
    try {
      await api('/auth/logout', { method: 'POST' });
      encerrarSocket();
      queryClient.clear();
      limparEmpresaDaPagina();
      canalSessao.current?.postMessage('logout');
      await navigate({ to: '/login', replace: true });
    } catch {
      toast.error('Não foi possível sair. Tente novamente.');
    } finally {
      setSigningOut(false);
    }
  }

  function closeMobileMenu() {
    setMobileOpen(false);
    mobileToggle.current?.focus();
  }

  function signOutButton(compact = false) {
    return (
      <Button
        variant="ghost"
        size={compact ? 'icon' : 'sm'}
        onClick={signOut}
        disabled={signingOut}
        aria-label={signingOut ? 'Saindo' : 'Sair'}
        title={compact ? 'Sair' : undefined}
        className="w-full justify-start text-sidebar-foreground hover:bg-muted hover:text-foreground"
      >
        <LogOut className={`size-4 shrink-0 ${compact ? 'mx-auto' : ''}`} aria-hidden="true" />
        {!compact && (signingOut ? 'Saindo…' : 'Sair')}
      </Button>
    );
  }

  return (
    <div className="flex h-dvh w-full bg-background text-foreground">
      <a href="#conteudo-principal" className="sr-only z-20 rounded-md bg-card px-4 py-3 focus:not-sr-only focus:absolute focus:top-2 focus:left-2">
        Ir para o conteúdo
      </a>
      <aside
        id="navegacao-desktop"
        className={`hidden shrink-0 flex-col border-r bg-sidebar lg:flex ${sidebarOpen ? 'w-56' : 'w-16'}`}
      >
        <Link
          to="/dashboard"
          aria-label="WMS Nadel · Visão geral"
          className={`flex h-16 shrink-0 items-center gap-3 border-b ${sidebarOpen ? 'px-4' : 'justify-center'}`}
        >
          <BrandMark />
          {sidebarOpen && (
            <span className="min-w-0">
              <span className="block font-semibold text-foreground">WMS Nadel</span>
              <span className="block text-xs text-muted-foreground">Gestão de estoque</span>
            </span>
          )}
        </Link>
        <div className="flex-1 overflow-y-auto px-3 py-4">
          {sidebarOpen && <p className="mb-2 px-3 text-xs font-semibold text-muted-foreground">Operação</p>}
          <Navigation compact={!sidebarOpen} admin={admin} />
        </div>
        <div className="border-t p-3">{signOutButton(!sidebarOpen)}</div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 bg-card">
          <header className="flex h-16 items-center justify-between gap-3 border-b px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                ref={mobileToggle}
                aria-label={mobileOpen ? 'Fechar menu' : 'Abrir menu'}
                aria-expanded={mobileOpen}
                aria-controls="navegacao-mobile"
                className="lg:hidden"
                onClick={() => setMobileOpen(!mobileOpen)}
              >
                {mobileOpen ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={sidebarOpen ? 'Recolher menu' : 'Expandir menu'}
                title={sidebarOpen ? 'Recolher menu' : 'Expandir menu'}
                aria-expanded={sidebarOpen}
                aria-controls="navegacao-desktop"
                className="hidden lg:inline-flex"
                onClick={() => setSidebarOpen(!sidebarOpen)}
              >
                {sidebarOpen
                  ? <PanelLeftClose className="size-4" aria-hidden="true" />
                  : <PanelLeftOpen className="size-4" aria-hidden="true" />}
              </Button>
              <BrandMark className="size-7 lg:hidden [&_svg]:size-4" />
              <span className="hidden font-semibold sm:inline lg:text-muted-foreground">WMS Nadel</span>
              {current && (
                <div className="hidden items-center gap-3 lg:flex">
                  <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                  <span className="font-semibold">{current.label}</span>
                </div>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-1 sm:gap-2">
              {erroEmpresas ? (
                <Button size="sm" variant="outline" onClick={() => void buscarEmpresas()}>Recarregar empresas</Button>
              ) : (
                <div className="flex min-w-0 max-w-[12rem] items-center gap-2 sm:max-w-64">
                  {empresa?.logo_url && <img src={empresa.logo_url} alt="" referrerPolicy="no-referrer" className="hidden size-6 shrink-0 rounded object-contain sm:block" />}
                  <label htmlFor="empresa-ativa" className="sr-only">Empresa ativa</label>
                  <select
                    id="empresa-ativa"
                    value={empresa?.id ?? ''}
                    disabled={!empresa || trocandoEmpresa || signingOut}
                    onChange={(event) => void trocarEmpresa(event.currentTarget.value)}
                    className="min-h-11 w-full min-w-0 truncate rounded-md border border-input bg-background px-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-focus lg:min-h-9"
                  >
                    {!empresa && <option value="">Carregando empresa…</option>}
                    {empresas?.map(({ id, nome }) => <option key={id} value={id}>{nome}</option>)}
                  </select>
                </div>
              )}
              <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={dark ? 'Ativar tema claro' : 'Ativar tema escuro'}
              title={dark ? 'Ativar tema claro' : 'Ativar tema escuro'}
              onClick={() => setTheme(dark ? 'light' : 'dark')}
            >
              <ThemeIcon className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </header>
          <div
            id="navegacao-mobile"
            hidden={!mobileOpen}
            className="max-h-[55dvh] overflow-y-auto border-b bg-sidebar p-4 lg:hidden"
            onKeyDown={(event) => {
              if (event.key === 'Escape') closeMobileMenu();
            }}
          >
            <Navigation onNavigate={closeMobileMenu} admin={admin} />
            <div className="mt-3 border-t pt-2">{signOutButton()}</div>
          </div>
        </div>
        <main id="conteudo-principal" tabIndex={-1} className="min-w-0 flex-1 overflow-auto px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          {trocandoEmpresa ? <p role="status" className="text-sm text-muted-foreground">Trocando de empresa…</p> : <Outlet />}
        </main>
      </div>
    </div>
  );
}
