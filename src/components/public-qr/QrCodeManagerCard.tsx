import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from '@/components/ui/use-toast';
import MachineQRSection from '@/components/machine/MachineQRSection';
import { api, parsePublicQrToken, PUBLIC_QR_PREFIX, ServerQrCode } from '@/lib/publicQr';

const QrCodeManagerCard = ({ machine }: { machine: { id: string; name: string } }) => {
  const [codes, setCodes] = useState<ServerQrCode[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'revoke' | 'rotate' | null>(null);

  const load = () => api<ServerQrCode[]>(`/qr-codes?machineId=${machine.id}`).then(setCodes);
  useEffect(() => {
    load().catch(() => setCodes([]));
  }, [machine.id]);

  const active = codes?.find((c) => c.status === 'active' && c.publicUrl);

  const run = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    setConfirm(null);
    try {
      await api(path, 'POST', body);
      await load();
      toast({ title: done });
    } catch {
      toast({ variant: 'destructive', title: 'Handlingen mislykkedes' });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(active!.publicUrl!);
      toast({ title: 'Link kopieret' });
    } catch {
      toast({ variant: 'destructive', title: 'Kunne ikke kopiere linket' });
    }
  };

  if (!codes) return <p className="text-sm text-muted-foreground">Henter QR-kode…</p>;

  if (!active) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>QR-kode</CardTitle>
          <CardDescription>{codes.length ? 'Den tidligere QR-kode er ikke længere aktiv.' : 'Maskinen har ingen QR-kode endnu.'}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button disabled={busy} onClick={() => run('/qr-codes', { machineId: machine.id }, 'QR-kode oprettet')}>Opret QR-kode</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <MachineQRSection machine={machine} qrValue={active.publicUrl!} />
      <p className="break-all rounded-md bg-muted px-3 py-2 text-xs" data-testid="public-url">{active.publicUrl}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={copy}>Kopiér link</Button>
        <Button variant="outline" size="sm" asChild>
          <a href={`${PUBLIC_QR_PREFIX}${parsePublicQrToken(active.publicUrl!)}?visning=offentlig`} target="_blank" rel="noreferrer">Åbn offentlig side</a>
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm('rotate')}>Udskift kode</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm('revoke')}>Spær kode</Button>
      </div>
      {confirm && (
        <div className="space-y-2 rounded-md border border-destructive/40 p-3 text-sm" role="alertdialog" aria-label="Bekræft">
          <p>Den nuværende QR-kode holder op med at virke med det samme{confirm === 'rotate' ? ', og der oprettes en ny' : ''}.</p>
          <div className="flex gap-2">
            <Button variant="destructive" size="sm" onClick={() => run(`/qr-codes/${active.id}/${confirm}`, {}, confirm === 'rotate' ? 'QR-kode udskiftet' : 'QR-kode spærret')}>Bekræft</Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>Annuller</Button>
          </div>
        </div>
      )}
    </div>
  );
};

export default QrCodeManagerCard;
