import { FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/apiClient';
import { isDemoMode } from '@/lib/appMode';

interface AuditRow {
  id: string;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

interface AuditList {
  items: AuditRow[];
  total: number;
}

const ACTION_LABELS: Record<string, string> = {
  create: 'Oprettet',
  update: 'Opdateret',
  delete: 'Slettet',
  restore: 'Gendannet',
  login: 'Login',
  logout: 'Logout',
  upload: 'Upload',
  download: 'Download',
  status_change: 'Statusændring',
  assign: 'Tildelt',
  unassign: 'Fjernet',
  submit: 'Indsendt',
  approve: 'Godkendt',
  reject: 'Afvist',
  export: 'Eksporteret',
  archive: 'Arkiveret',
};

const emptyFilters = {
  action: '',
  entityType: '',
  entityId: '',
  actorUserId: '',
  from: '',
  to: '',
};

const AuditLog = () => {
  const [filters, setFilters] = useState(emptyFilters);
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (next = filters) => {
    if (isDemoMode) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (next.action) params.set('action', next.action);
      if (next.entityType) params.set('entityType', next.entityType);
      if (next.entityId) params.set('entityId', next.entityId);
      if (next.actorUserId) params.set('actorUserId', next.actorUserId);
      if (next.from) params.set('from', new Date(next.from).toISOString());
      if (next.to) params.set('to', new Date(next.to).toISOString());
      params.set('limit', '100');
      const res = await apiRequest<{ data: AuditList }>(`/audit-logs?${params.toString()}`);
      setRows(res.data.items);
      setTotal(res.data.total);
      setError(null);
    } catch (err) {
      setRows([]);
      setTotal(0);
      setError(err instanceof ApiClientError && err.status === 403 ? 'Kun administratorer kan se revisionsloggen.' : 'Revisionsloggen kunne ikke hentes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onFilter = (e: FormEvent) => {
    e.preventDefault();
    load(filters);
  };

  if (isDemoMode) {
    return (
      <main className="page-container space-y-4">
        <h1 className="text-3xl font-bold tracking-tight">Revisionslog</h1>
        <p className="text-muted-foreground">Demotilstand har ingen serverforbindelse, så revisionsloggen vises ikke.</p>
      </main>
    );
  }

  return (
    <main className="page-container space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Revisionslog</h1>
        <p className="text-muted-foreground">Skrivebeskyttet oversigt over login og administrative ændringer i virksomheden.</p>
      </div>

      <Card>
        <CardHeader><CardTitle>Filtre</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={onFilter} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="audit-action">Handling</Label>
              <select id="audit-action" className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })}>
                <option value="">Alle</option>
                {Object.entries(ACTION_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-entity-type">Objekttype</Label>
              <Input id="audit-entity-type" value={filters.entityType} onChange={(e) => setFilters({ ...filters, entityType: e.target.value })} placeholder="fx customer" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-entity-id">Objekt-id</Label>
              <Input id="audit-entity-id" value={filters.entityId} onChange={(e) => setFilters({ ...filters, entityId: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-actor">Aktør-id</Label>
              <Input id="audit-actor" value={filters.actorUserId} onChange={(e) => setFilters({ ...filters, actorUserId: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-from">Fra</Label>
              <Input id="audit-from" type="datetime-local" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-to">Til</Label>
              <Input id="audit-to" type="datetime-local" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <Button type="submit">Filtrer</Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {error && <p className="text-destructive">{error}</p>}
      {loading && <p className="text-muted-foreground">Henter revisionslog…</p>}
      <p className="text-sm text-muted-foreground">{total} rækker</p>
      <div className="space-y-3">
        {rows.map((row) => (
          <Card key={row.id} data-testid={`audit-${row.id}`}>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg">{ACTION_LABELS[row.action] || row.action} · {row.entityType}</CardTitle>
              <p className="text-sm text-muted-foreground">
                {row.actorName || 'System'}{row.actorEmail ? ` · ${row.actorEmail}` : ''} · {new Date(row.createdAt).toLocaleString('da-DK')}
              </p>
            </CardHeader>
            <CardContent className="text-sm space-y-1">
              {row.entityId && <p>Objekt: {row.entityId}</p>}
              {row.details && <pre className="whitespace-pre-wrap break-all text-xs bg-muted p-2 rounded-md">{JSON.stringify(row.details, null, 2)}</pre>}
            </CardContent>
          </Card>
        ))}
        {!loading && !rows.length && !error && <p className="text-muted-foreground">Ingen rækker matcher filtrene.</p>}
      </div>
    </main>
  );
};

export default AuditLog;
