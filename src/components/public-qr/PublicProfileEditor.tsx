import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/use-toast';
import { apiBlob } from '@/lib/apiClient';
import { api, KeyValues, label, ProfileResponse, PublicEquipment, PublicProfile } from '@/lib/publicQr';
import PublicMachineView from './PublicMachineView';

const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';

const Field: React.FC<{ id: string; title: string } & React.InputHTMLAttributes<HTMLInputElement>> = ({ id, title, ...props }) => (
  <div className="space-y-1.5">
    <Label htmlFor={id}>{title}</Label>
    <Input id={id} maxLength={200} {...props} />
  </div>
);

const parseYear = (v: string) => (v ? Number(v) : undefined);

const KeyValueEditor: React.FC<{ id: string; title: string; keys: string[]; values: KeyValues; onChange: (v: KeyValues) => void }> = ({ id, title, keys, values, onChange }) => {
  const free = keys.filter((k) => !(k in values));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium mb-2">{title}</legend>
      {Object.entries(values).map(([k, v]) => (
        <div key={k} className="flex items-end gap-2">
          <div className="flex-1 min-w-0">
            <Field id={`${id}-${k}`} title={label(k)} value={v} onChange={(e) => onChange({ ...values, [k]: e.target.value })} />
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label={`Fjern ${label(k)}`} onClick={() => { const { [k]: _removed, ...rest } = values; onChange(rest); }}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      {free.length > 0 && (
        <select aria-label={`Tilføj til ${title}`} className={selectClass} value="" onChange={(e) => e.target.value && onChange({ ...values, [e.target.value]: '' })}>
          <option value="">Tilføj felt…</option>
          {free.map((k) => <option key={k} value={k}>{label(k)}</option>)}
        </select>
      )}
    </fieldset>
  );
};

// Re-encoding through a canvas shrinks the file and drops camera metadata.
const toJpegBase64 = async (file: File): Promise<string> => {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
};

const PublicProfileEditor = ({ machineId }: { machineId: string }) => {
  const base = `/qr-codes/machines/${machineId}`;
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [form, setForm] = useState<PublicProfile | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const apply = (res: ProfileResponse, keepForm = false) => {
    setData(res);
    if (!keepForm) setForm(res.profile);
  };

  useEffect(() => {
    api<ProfileResponse>(`${base}/profile`).then((r) => apply(r)).catch(() => setError(true));
  }, [base]);

  const imageKey = data?.images.map((i) => i.id).join(',') || '';
  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];
    Promise.all(
      (imageKey ? imageKey.split(',') : []).map(async (id) => {
        const url = URL.createObjectURL(await apiBlob(`${base}/images/${id}`));
        created.push(url);
        return [id, url] as const;
      })
    ).then((pairs) => !cancelled && setUrls(Object.fromEntries(pairs))).catch(() => undefined);
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [base, imageKey]);

  if (error) return <p className="text-sm text-destructive">De offentlige oplysninger kunne ikke hentes.</p>;
  if (!data || !form) return <p className="text-sm text-muted-foreground">Henter offentlige oplysninger…</p>;

  const { catalog } = data.settings;
  const published = data.profile.isPublished;
  const set = (patch: Partial<PublicProfile>) => setForm({ ...form, ...patch });
  const setEq = (i: number, patch: Partial<PublicEquipment>) => set({ equipment: form.equipment.map((e, j) => (j === i ? { ...e, ...patch } : e)) });

  const act = async (fn: () => Promise<void>, fail: string) => {
    setBusy(true);
    try {
      await fn();
    } catch {
      toast({ variant: 'destructive', title: fail });
    } finally {
      setBusy(false);
    }
  };

  const save = (isPublished: boolean) =>
    act(async () => {
      const { approvedAt: _a, ...body } = form;
      apply(await api<ProfileResponse>(`${base}/profile`, 'PUT', { ...body, isPublished }));
      toast({ title: isPublished ? 'Oplysningerne er offentliggjort' : 'Gemt uden offentliggørelse' });
    }, 'Kunne ikke gemme. Kontrollér at årgang er mellem 1900 og 2100.');

  const reload = async () => apply(await api<ProfileResponse>(`${base}/profile`), true);

  const upload = (file?: File) =>
    file && act(async () => {
      await api(`${base}/images`, 'POST', { dataBase64: await toJpegBase64(file) });
      await reload();
    }, 'Billedet kunne ikke tilføjes. Brug JPEG eller PNG (højst 6 billeder).');

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Offentlige oplysninger</CardTitle>
          <CardDescription>
            {published ? 'Status: offentliggjort.' : 'Status: ikke offentliggjort.'} Kun det, du godkender her, kan ses af besøgende.
            {!data.settings.enabled && ' Offentlig QR-adgang er slået fra for virksomheden under Indstillinger.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="pub-name" title="Offentligt navn" placeholder="Maskinens navn" value={form.publicName} onChange={(e) => set({ publicName: e.target.value })} />
            <Field id="pub-category" title="Type" placeholder="Fx lastbil" value={form.category} onChange={(e) => set({ category: e.target.value })} />
            <Field id="pub-year" title="Årgang" type="number" value={form.year ?? ''} onChange={(e) => set({ year: parseYear(e.target.value) ?? null })} />
          </div>
          <KeyValueEditor id="ident" title={label('identificationNumbers')} keys={catalog.identificationKeys} values={form.identificationNumbers} onChange={(identificationNumbers) => set({ identificationNumbers })} />
          <KeyValueEditor id="spec" title={label('specifications')} keys={catalog.specificationKeys} values={form.specifications} onChange={(specifications) => set({ specifications })} />

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium mb-2">{label('equipment')}</legend>
            {form.equipment.map((e, i) => (
              <div key={i} className="space-y-3 rounded-md border p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`eq-${i}-type`}>Udstyrstype</Label>
                    <select id={`eq-${i}-type`} className={selectClass} value={e.type} onChange={(ev) => setEq(i, { type: ev.target.value })}>
                      {catalog.equipmentTypes.map((t) => <option key={t} value={t}>{label(t)}</option>)}
                    </select>
                  </div>
                  <Field id={`eq-${i}-label`} title="Betegnelse" value={e.label || ''} onChange={(ev) => setEq(i, { label: ev.target.value })} />
                  <Field id={`eq-${i}-man`} title="Producent" value={e.manufacturer || ''} onChange={(ev) => setEq(i, { manufacturer: ev.target.value })} />
                  <Field id={`eq-${i}-model`} title="Model" value={e.model || ''} onChange={(ev) => setEq(i, { model: ev.target.value })} />
                  <Field id={`eq-${i}-year`} title="Årgang" type="number" value={e.year ?? ''} onChange={(ev) => setEq(i, { year: parseYear(ev.target.value) })} />
                  <Field id={`eq-${i}-sn`} title="Serienummer" value={e.serialNumber || ''} onChange={(ev) => setEq(i, { serialNumber: ev.target.value })} />
                </div>
                <KeyValueEditor id={`eq-${i}-spec`} title="Udstyrets specifikationer" keys={catalog.specificationKeys} values={e.specifications || {}} onChange={(specifications) => setEq(i, { specifications })} />
                <Button type="button" variant="ghost" size="sm" onClick={() => set({ equipment: form.equipment.filter((_, j) => j !== i) })}>Fjern udstyr</Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" disabled={form.equipment.length >= 20} onClick={() => set({ equipment: [...form.equipment, { type: 'engine' }] })}>
              <Plus className="mr-1 h-4 w-4" /> Tilføj udstyr
            </Button>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium mb-2">Offentlige billeder</legend>
            <p className="text-xs text-muted-foreground">Billeder gemmes med det samme. Kontrollér at de ikke viser personer eller fortrolige oplysninger.</p>
            <div className="flex flex-wrap gap-3">
              {data.images.map((img) => (
                <div key={img.id} className="space-y-1">
                  {urls[img.id] && <img src={urls[img.id]} alt={img.caption || 'Offentligt billede'} className="h-24 w-32 rounded object-cover" />}
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => act(async () => { await api(`${base}/images/${img.id}`, 'DELETE'); await reload(); }, 'Kunne ikke fjerne billedet')}>Fjern billede</Button>
                </div>
              ))}
            </div>
            <Input aria-label="Tilføj billede" type="file" accept="image/jpeg,image/png" disabled={busy || data.images.length >= 6} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
          </fieldset>

          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => save(true)}>{published ? 'Gem ændringer' : 'Godkend og offentliggør'}</Button>
            <Button variant="outline" disabled={busy} onClick={() => save(false)}>{published ? 'Fjern offentliggørelse' : 'Gem kladde'}</Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Forhåndsvisning</CardTitle>
          <CardDescription>Sådan ser besøgende de gemte oplysninger med virksomhedens valgte felter.</CardDescription>
        </CardHeader>
        <CardContent className="max-w-xl">
          <PublicMachineView machine={data.preview} imageUrl={(id) => urls[id]} />
        </CardContent>
      </Card>
    </div>
  );
};

export default PublicProfileEditor;
