import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api, ServerTimeEntry } from '@/lib/publicQr';

const STATUS: Record<string, string> = {
  draft: 'Kladde',
  active: 'Aktiv',
  submitted: 'Indsendt',
  approved: 'Godkendt',
  rejected: 'Afvist',
  correction_requested: 'Rettelse ønsket',
  exported_to_payroll: 'Sendt til løn',
  invoiced: 'Faktureret',
  archived: 'Arkiveret',
};

const MachineTimeEntryHistory = ({
  machineId,
  readAllTimeEntries,
  refreshKey = 0,
}: {
  machineId: string;
  readAllTimeEntries: boolean;
  refreshKey?: number;
}) => {
  const [entries, setEntries] = useState<ServerTimeEntry[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setEntries(null);
    api<ServerTimeEntry[]>(`/machines/${encodeURIComponent(machineId)}/time-entries`)
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [machineId, refreshKey]);

  return (
    <Card data-testid="machine-time-entries">
      <CardHeader>
        <CardTitle>{readAllTimeEntries ? 'Tidsregistreringer' : 'Mine tidsregistreringer'}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        {!entries && <p className="text-muted-foreground">Henter…</p>}
        {entries?.length === 0 && <p className="text-muted-foreground">Ingen tidsregistreringer.</p>}
        <ul className="divide-y">
          {entries?.map((entry) => (
            <li key={entry.id} className="py-2">
              <p className="font-medium">{entry.description || 'Uden beskrivelse'}</p>
              <p className="text-muted-foreground">
                {new Date(entry.startTime).toLocaleDateString('da-DK')} · {entry.user?.fullName} · {entry.durationMinutes ?? 0} min · {STATUS[entry.status] || entry.status}
              </p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
};

export default MachineTimeEntryHistory;
