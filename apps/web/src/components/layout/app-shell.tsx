import { Outlet, useNavigate, useLocation } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { LayoutDashboard, Package, CheckCircle2, Bell, Settings, LogOut, Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';

const navigation = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/produtos', label: 'Produtos', icon: Package },
  { to: '/full', label: 'Full', icon: CheckCircle2 },
  { to: '/coletor', label: 'Coletor', icon: Bell },
  { to: '/settings/integracao', label: 'Integrações', icon: Settings },
] as const;

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const [signingOut, setSigningOut] = useState(false);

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
    <div className="flex h-screen w-screen bg-background text-foreground">
      <aside
        className={`flex shrink-0 flex-col border-r border-border bg-card transition-all duration-300 ${
          sidebarOpen ? 'w-64' : 'w-16 overflow-hidden'
        }`}
      >
        <div className="flex items-center gap-2 px-4 py-4 bg-muted border-b border-border">
          <div className="flex items-center gap-1">
            <div className="w-2 h-2 rounded-full bg-primary"></div>
            <div className="w-2 h-2 rounded-full bg-success"></div>
            <div className="w-2 h-2 rounded-full bg-warning"></div>
          </div>
          {sidebarOpen && <span className="font-semibold tracking-tight">WMS Nadel</span>}
        </div>
        <nav className="flex-1 px-2 py-4 space-y-1">
          {navigation.map((item) => {
            const active = location.pathname.startsWith(item.to);
            return (
              <button
                key={item.to}
                onClick={() => navigate({ to: item.to })}
                className={`flex items-center gap-3 w-full px-3 py-2 rounded-md text-sm transition-colors ${
                  active
                    ? 'bg-accent text-accent-foreground'
                    : 'text-sidebar-foreground hover:bg-secondary hover:text-accent-foreground'
                }`}
              >
                <item.icon className="size-5" aria-hidden="true" />
                {sidebarOpen && <span>{item.label}</span>}
              </button>
            );
          })}
        </nav>
        <div className="p-3 border-t border-border">
          <Button
            variant="destructive"
            size="sm"
            onClick={signOut}
            disabled={signingOut}
            aria-label="Sair"
            className="w-full flex items-center gap-2"
          >
            <LogOut className="size-4" aria-hidden="true" />
            {sidebarOpen && <span>Sair</span>}
          </Button>
        </div>
      </aside>
      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-border bg-card">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Alternar menu"
              className={`rounded-md p-2 text-sidebar-foreground hover:bg-secondary ${sidebarOpen ? 'hidden lg:block' : ''}`}
              onClick={() => setSidebarOpen(false)}
            >
              <X className="size-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Abrir menu"
              className={`rounded-md p-2 text-sidebar-foreground hover:bg-secondary ${sidebarOpen ? 'lg:hidden' : ''}`}
              onClick={() => setSidebarOpen(true)}
            >
              <Menu className="size-5" aria-hidden="true" />
            </button>
            <span className="font-semibold text-sm">{sidebarOpen ? 'Nadel WMS' : 'WMS'}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm">Perfil</Button>
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
