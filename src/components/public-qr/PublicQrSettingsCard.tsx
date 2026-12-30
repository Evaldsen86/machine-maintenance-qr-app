import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/use-toast';
import { api, label, PublicQrSettings } from '@/lib/publicQr';

const PublicQrSettingsCard = () => {
  const [settings, setSettings] = useState<PublicQrSettings | null>(null);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<PublicQrSettings>('/qr-codes/settings').then(setSettings).catch(() => setError(true));
  }, []);

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      setSettings(await api<PublicQrSettings>('/qr-codes/settings', 'PUT', { enabled: settings.enabled, publicFields: settings.publicFields }));
      toast({ title: 'Indstillinger gemt' });
    } catch {
      toast({ variant: 'destructive', title: 'Kunne ikke gemme indstillingerne' });
    } finally {
      setSaving(false);
    }
  };

  const toggle = (field: string, on: boolean) =>
    settings && setSettings({ ...settings, publicFields: on ? [...settings.publicFields, field] : settings.publicFields.filter((f) => f !== field) });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Offentlig QR-adgang</CardTitle>
        <CardDescription>Vælg hvilke tekniske oplysninger alle kan se, når de scanner en QR-kode. Gælder hele virksomheden.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {error && <p className="text-sm text-destructive">Indstillingerne kunne ikke hentes.</p>}
        {!settings && !error && <p className="text-sm text-muted-foreground">Henter indstillinger…</p>}
        {settings && (
          <>
            <div className="flex items-center gap-3">
              <Switch id="public-qr-enabled" checked={settings.enabled} onCheckedChange={(enabled) => setSettings({ ...settings, enabled })} />
              <Label htmlFor="public-qr-enabled">Tillad offentlig visning via QR-kode</Label>
            </div>
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-3 text-sm font-medium">Synlige felter</legend>
              {settings.catalog.fields.map((f) => (
                <div key={f} className="flex items-center gap-2">
                  <Checkbox id={`field-${f}`} checked={settings.publicFields.includes(f)} onCheckedChange={(v) => toggle(f, v === true)} />
                  <Label htmlFor={`field-${f}`} className="font-normal">{label(f)}</Label>
                </div>
              ))}
            </fieldset>
            <p className="text-xs text-muted-foreground">Hver maskine skal desuden godkendes enkeltvis. Servicehistorik, opgaver, dokumenter og priser vises aldrig.</p>
            <Button onClick={save} disabled={saving}>{saving ? 'Gemmer…' : 'Gem indstillinger'}</Button>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default PublicQrSettingsCard;
