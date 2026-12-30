import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import PublicProfileEditor from '@/components/public-qr/PublicProfileEditor';
import QrCodeManagerCard from '@/components/public-qr/QrCodeManagerCard';
import { useAuth } from '@/hooks/useAuth';
import { api, ServerMachine, ServerTimeEntry } from '@/lib/publicQr';

const STATUS: Record<string, string> = {
  active: 'Aktiv', inactive: 'Inaktiv', maintenance: 'Vedligeholdelse', repair: 'Reparation', retired: 'Udgået',
  draft: 'Kladde', submitted: 'Indsendt', approved: 'Godkendt', rejected: 'Afvist', correction_requested: 'Rettelse ønsket',
  exported_to_payroll: 'Sendt til løn', invoiced: 'Faktureret', archived: 'Arkiveret',
};

const ServerMachineDetail = () => {
  const { id = '' } = useParams<{ id: string }>();
  const caps = useAuth().user?.capabilities;
  const [machine, setMachine] = useState<ServerMachine | null>(null);
  const [entries, setEntries] = useState<ServerTimeEntry[] | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    setMachine(null);
    setEntries(null);
    setMissing(false);
    if (!caps?.readMachines) return setMissing(true);
    const path = `/machines/${encodeURIComponent(id)}`;
    api<ServerMachine>(path).then(setMachine).catch(() => setMissing(true));
    if (caps.readTimeEntries) api<ServerTimeEntry[]>(`${path}/time-entries`).then(setEntries).catch(() => setEntries([]));
  }, [id, caps?.readMachines, caps?.readTimeEntries]);

  if (missing) {
    return (
      <main className="page-container space-y-3">
        <h1 className="text-2xl font-bold">Maskine ikke fundet</h1>
        <p className="text-muted-foreground">Maskinen findes ikke, eller du har ikke adgang til den.</p>
        <Link to="/dashboard" className="text-primary underline">Tilbage til oversigten</Link>
      </main>
    );
  }
  if (!machine) return <p className="page-container text-muted-foreground">Indlæser maskine…</p>;

  const rows: [string, string | null][] = [
    ['Producent', machine.brand],
    ['Model', machine.model],
    ['Serienummer', machine.serialNumber],
    ['Status', STATUS[machine.status] || machine.status],
    ['Placering', machine.locationName],
    ['Intern beskrivelse', machine.description],
  ];

  return (
    <main className="page-container space-y-6">
      <Link to="/dashboard" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary">
        <ArrowLeft className="h-4 w-4" /> Alle maskiner
      </Link>
      <h1 className="text-3xl font-bold tracking-tight break-words">{machine.name}</h1>
      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <div className="space-y-6 min-w-0">
          <Card>
            <CardHeader><CardTitle>Maskindata</CardTitle></CardHeader>
            <CardContent>
              <dl className="divide-y text-sm">
                {rows.filter(([, v]) => v).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 py-2">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="text-right break-words min-w-0">{v}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
          {caps?.readTimeEntries && (
            <Card>
              <CardHeader><CardTitle>{caps.readAllTimeEntries ? 'Tidsregistreringer' : 'Mine tidsregistreringer'}</CardTitle></CardHeader>
              <CardContent className="text-sm">
                {!entries && <p className="text-muted-foreground">Henter…</p>}
                {entries?.length === 0 && <p className="text-muted-foreground">Ingen tidsregistreringer.</p>}
                <ul className="divide-y">
                  {entries?.map((e) => (
                    <li key={e.id} className="py-2">
                      <p className="font-medium">{e.description || 'Uden beskrivelse'}</p>
                      <p className="text-muted-foreground">
                        {new Date(e.startTime).toLocaleDateString('da-DK')} · {e.user?.fullName} · {e.durationMinutes ?? 0} min · {STATUS[e.status] || e.status}
                      </p>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
        {caps?.managePublicQr && <div className="min-w-0"><QrCodeManagerCard machine={machine} /></div>}
      </div>
      {caps?.managePublicQr && <PublicProfileEditor machineId={machine.id} />}
    </main>
  );
};

export default ServerMachineDetail;
