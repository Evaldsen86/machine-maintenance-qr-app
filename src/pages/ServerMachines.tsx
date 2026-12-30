import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { ApiClientError } from '@/lib/apiClient';
import { api, ServerMachine } from '@/lib/publicQr';

const FIELDS = [
  ['name', 'Navn', true],
  ['brand', 'Producent', false],
  ['model', 'Model', true],
  ['serialNumber', 'Serienummer', true],
  ['locationName', 'Placering', false],
  ['description', 'Intern beskrivelse', false],
] as const;

const ServerMachines = () => {
  const { user } = useAuth();
  const caps = user?.capabilities;
  const [machines, setMachines] = useState<ServerMachine[] | null>(null);
  const [error, setError] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (caps?.readMachines) api<ServerMachine[]>('/machines').then(setMachines).catch(() => setError(true));
  }, [caps?.readMachines]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim()));
      const created = await api<ServerMachine>('/machines', 'POST', body);
      setMachines((m) => [created, ...(m || [])]);
      setForm({});
      setAdding(false);
      toast({ title: 'Maskine oprettet' });
    } catch (err) {
      toast({ variant: 'destructive', title: err instanceof ApiClientError && err.status === 409 ? 'Serienummeret findes allerede' : 'Kunne ikke oprette maskinen' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="page-container space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Maskiner</h1>
          <p className="text-muted-foreground">Velkommen, {user?.name}.</p>
        </div>
        {caps?.manageMachines && !adding && (
          <Button onClick={() => setAdding(true)}><Plus className="mr-2 h-4 w-4" />Ny maskine</Button>
        )}
      </div>

      {!caps?.readMachines && <p>Din bruger har endnu ikke adgang til maskiner. Kontakt din administrator.</p>}

      {adding && (
        <Card>
          <CardHeader><CardTitle>Ny maskine</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={submit} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {FIELDS.map(([key, title, required]) => (
                  <div key={key} className="space-y-1.5">
                    <Label htmlFor={`new-${key}`}>{title}</Label>
                    <Input id={`new-${key}`} required={required} maxLength={200} value={form[key] || ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Button type="submit" disabled={saving}>Gem maskine</Button>
                <Button type="button" variant="ghost" onClick={() => setAdding(false)}>Annuller</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {error && <p className="text-destructive">Maskinerne kunne ikke hentes.</p>}
      {caps?.readMachines && !machines && !error && <p className="text-muted-foreground">Henter maskiner…</p>}
      {machines?.length === 0 && <p className="text-muted-foreground">Der er ingen maskiner endnu.</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {machines?.map((m) => (
          <Link key={m.id} to={`/machine/${m.id}`} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Card className="h-full transition-colors hover:border-primary">
              <CardHeader className="pb-2"><CardTitle className="text-lg">{m.name}</CardTitle></CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                <p>{[m.brand, m.model].filter(Boolean).join(' ')}</p>
                <p>Serienummer: {m.serialNumber}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </main>
  );
};

export default ServerMachines;
