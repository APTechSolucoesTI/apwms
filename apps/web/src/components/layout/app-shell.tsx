import { Outlet, useNavigate, useLocation } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { LayoutDashboard, Package, Warehouse, CheckCircle2, ScanLine, Settings, LogOut, Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useRealtimeInvalidation } from '@/hooks/use-realtime';

const navigation = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/produtos', label: 'Produtos', icon: Package },
  { to: '/estoque', label: 'Estoque físico', icon: Warehouse },
  { to: '/full', label: 'Full', icon: CheckCircle2 },
  { to: '/coletor', label: 'Coletor', icon: ScanLine },
  { to: '/settings/integracao', label: 'Integrações', icon: Settings },
] as const;

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const [signingOut, setSigningOut] = useState(false);
  useRealtimeInvalidation();

  async function signOut() {
    setSigningOut(true);
    try {
      await api('/auth/logout', { method: 'POST' });
      await navigate({ to: '/login', replace: true });
    } catch {
      toast.error('Não foi possível sair. Tente novamente.');
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="flex h-dvh w-full bg-background text-foreground">
      <aside
        className={`flex shrink-0 flex-col border-r border-border bg-card lg:transition-[width] lg:duration-200 motion-reduce:transition-none ${
          sidebarOpen ? 'w-14 lg:w-64' : 'w-14 overflow-hidden lg:w-16'
        }`}
      >
        <div className="flex items-center justify-center gap-2 border-b border-border bg-muted py-4 lg:justify-start lg:px-4">
          <div className="flex items-center gap-1">
            <div className="w-2 h-2 rounded-full bg-primary"></div>
            <div className="w-2 h-2 rounded-full bg-success"></div>
            <div className="w-2 h-2 rounded-full bg-warning"></div>
          </div>
          {sidebarOpen && <span className="hidden font-semibold tracking-tight lg:inline">WMS Nadel</span>}
        </div>
        <nav aria-label="Menu principal" className="flex-1 px-2 py-4 space-y-1">
          {navigation.map((item) => {
            const active = location.pathname.startsWith(item.to);
            return (
              <button
                key={item.to}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate({ to: item.to })}
                className={`flex min-h-11 w-full items-center justify-center gap-3 rounded-md text-sm transition-colors lg:min-h-9 lg:justify-start lg:px-3 ${
                  active
                    ? 'bg-accent text-accent-foreground'
                    : 'text-sidebar-foreground hover:bg-secondary hover:text-accent-foreground'
                }`}
              >
                <item.icon className="size-5" aria-hidden="true" />
                {sidebarOpen && <span className="hidden lg:inline">{item.label}</span>}
              </button>
            );
          })}
        </nav>
        <div className="border-t border-border px-1.5 py-3 lg:px-3">
          <Button
            variant="destructive"
            size="sm"
            onClick={signOut}
            disabled={signingOut}
            aria-label="Sair"
            className="flex min-h-11 w-full items-center gap-2 px-0 lg:min-h-9 lg:px-3"
          >
            <LogOut className="size-4" aria-hidden="true" />
            {sidebarOpen && <span className="hidden lg:inline">Sair</span>}
          </Button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex shrink-0 items-center justify-between border-b border-border bg-card px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Recolher menu"
              className={`rounded-md p-2 text-sidebar-foreground hover:bg-secondary ${sidebarOpen ? 'hidden lg:block' : ''}`}
              onClick={() => setSidebarOpen(false)}
            >
              <X className="size-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Expandir menu"
              className={`rounded-md p-2 text-sidebar-foreground hover:bg-secondary ${sidebarOpen ? 'hidden' : 'block'}`}
              onClick={() => setSidebarOpen(true)}
            >
              <Menu className="size-5" aria-hidden="true" />
            </button>
            <span className="font-semibold text-sm">Nadel WMS</span>
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-3 sm:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
