import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api } from '@/lib/publicQr';
import { InboxItem, formatTime } from '@/lib/automation';

const NotificationBell = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [inbox, setInbox] = useState<{ items: InboxItem[]; unread: number; hasMore?: boolean }>({ items: [], unread: 0 });
  const [shown, setShown] = useState(30);
  const [error, setError] = useState(false);

  const load = useCallback((limit = shown) => {
    // The API pages at 30; requesting further pages keeps older unread rows reachable.
    const pages = Math.ceil(limit / 30);
    Promise.all(Array.from({ length: pages }, (_, i) => api<{ items: InboxItem[]; unread: number; hasMore: boolean }>(`/notifications?offset=${i * 30}`)))
      .then((parts) => {
        setInbox({ items: parts.flatMap((p) => p.items), unread: parts[0].unread, hasMore: parts[parts.length - 1].hasMore });
        setError(false);
      })
      .catch(() => setError(true));
  }, [shown]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const openItem = async (n: InboxItem) => {
    if (!n.readAt) await api(`/notifications/${n.id}/read`, 'PATCH').catch(() => undefined);
    load();
    if (n.linkPath?.startsWith('/') && !n.linkPath.startsWith('//')) {
      setOpen(false);
      navigate(n.linkPath);
    }
  };

  const more = () => {
    const next = shown + 30;
    setShown(next);
    load(next);
  };

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) load(); }}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={inbox.unread ? `Beskeder, ${inbox.unread} ulæste` : 'Beskeder'}>
          <Bell className="h-5 w-5" />
          {inbox.unread > 0 && (
            <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground">{inbox.unread}</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="notification-bell-panel max-h-96 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-0">
        <p className="border-b px-4 py-3 text-sm font-semibold">Beskeder</p>
        {error && <p className="px-4 py-3 text-sm text-destructive">Beskederne kunne ikke hentes.</p>}
        {!error && inbox.items.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">Ingen beskeder.</p>}
        <ul className="divide-y">
          {inbox.items.map((n) => (
            <li key={n.id}>
              <button type="button" onClick={() => openItem(n)} className={`w-full px-4 py-3 text-left text-sm hover:bg-muted ${n.readAt ? 'text-muted-foreground' : ''}`}>
                <span className={`block ${n.readAt ? '' : 'font-semibold'}`}>{n.title}</span>
                <span className="mt-0.5 block">{n.body}</span>
                <span className="mt-1 block text-xs text-muted-foreground">{formatTime(n.createdAt)}{!n.readAt && ' · Klik for at markere som læst'}</span>
              </button>
            </li>
          ))}
        </ul>
        {inbox.hasMore && (
          <button type="button" onClick={more} className="w-full border-t px-4 py-2 text-sm text-muted-foreground hover:bg-muted">Vis flere</button>
        )}
      </PopoverContent>
    </Popover>
  );
};

export default NotificationBell;
