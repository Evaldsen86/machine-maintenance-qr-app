import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { ApiClientError } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';
import { AutomationDelivery, AutomationExecution, AutomationRule, AutomationStatus, Recipients, RuleSchedule, formatTime, saveRule } from '@/lib/automation';

const ZONES: [string, string][] = [
  ['America/Nuuk', 'Grønland (Nuuk)'],
  ['America/Danmarkshavn', 'Danmarkshavn'],
  ['Europe/Copenhagen', 'Danmark (København)'],
  ['UTC', 'UTC'],
];
const ROLES: [string, string][] = [['leader', 'Ledere'], ['admin', 'Administratorer']];
const EXEC_STATUS: Record<string, string> = { queued: 'Venter på nyt forsøg', running: 'Kører', succeeded: 'Gennemført', partial: 'Delvist gennemført', failed: 'Fejlet', skipped: 'Sprunget over' };
const TRIGGER: Record<string, string> = { schedule: 'Planlagt', manual: 'Manuel', escalation: 'Eskalering' };
const selectClass = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50';

const deliveryLabel = (d: AutomationDelivery) => {
  if (d.status === 'delivered') return d.channel === 'in_app' ? 'Vist i appen' : d.isSimulated ? 'Simuleret (testtilstand)' : 'Sendt';
  if (d.status === 'queued') return d.nextAttemptAt ? 'Prøver igen' : 'I kø';
  if (d.status === 'failed') return 'Fejlet';
  if (d.status === 'cancelled') return d.lastError === 'rule_disabled' ? 'Annulleret (slået fra)' : 'Annulleret (løst)';
  return d.status;
};

const errorText = (err: unknown) =>
  err instanceof ApiClientError && err.status === 409 ? 'Reglen er ændret af en anden. Genindlæs siden.' : 'Kontrollér felterne, og prøv igen.';

const intervalLabel = (m: number) => (m === 60 ? 'Hver time' : `Hvert ${m}. minut`);
const validHours = (n: number) => Number.isFinite(n) && n >= 0.25 && n <= 720;
const hasRecipients = (r: Recipients) => Boolean(r.userIds?.length || r.roleCodes?.length);
const toggle = (list: string[] = [], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));

const RecipientPicker = ({ id, value, onChange, approvers }: { id: string; value: Recipients; onChange: (r: Recipients) => void; approvers: AutomationStatus['approvers'] }) => (
  <fieldset className="space-y-2">
    <legend className="mb-2 text-sm font-medium">Modtagere</legend>
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {ROLES.map(([code, label]) => (
        <div key={code} className="flex items-center gap-2">
          <Checkbox id={`${id}-${code}`} checked={Boolean(value.roleCodes?.includes(code))} onCheckedChange={(v) => onChange({ ...value, roleCodes: toggle(value.roleCodes, code, v === true) })} />
          <Label htmlFor={`${id}-${code}`} className="font-normal">{label}</Label>
        </div>
      ))}
      {approvers.map((a) => (
        <div key={a.id} className="flex items-center gap-2">
          <Checkbox id={`${id}-${a.id}`} checked={Boolean(value.userIds?.includes(a.id))} onCheckedChange={(v) => onChange({ ...value, userIds: toggle(value.userIds, a.id, v === true) })} />
          <Label htmlFor={`${id}-${a.id}`} className="font-normal">{a.fullName}</Label>
        </div>
      ))}
    </div>
  </fieldset>
);

const HoursInput = ({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (n: number) => void }) => (
  <div className="space-y-1.5">
    <Label htmlFor={id}>{label}</Label>
    <Input id={id} type="number" min={0.25} max={720} step={0.25} value={Number.isNaN(value) ? '' : value} onChange={(e) => onChange(e.target.valueAsNumber)} />
  </div>
);

interface RuleCardProps {
  rule: AutomationRule;
  status: AutomationStatus;
  canManage: boolean;
  onSaved: (r: AutomationRule) => void;
  onRefresh: () => void;
}

const RuleCard = ({ rule, status, canManage, onSaved, onRefresh }: RuleCardProps) => {
  const [draft, setDraft] = useState(rule);
  const [base, setBase] = useState(rule);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // Polling must not discard unsaved edits; only a new saved version resets the form.
  if (base.id !== rule.id || base.version !== rule.version) {
    setBase(rule);
    setDraft(rule);
  }

  const id = rule.ruleType.split('.')[1];
  const isTimer = rule.supportsEscalation;
  const set = (patch: Partial<AutomationRule>) => setDraft({ ...draft, ...patch });
  const esc = draft.escalation[0];
  const setEsc = (patch: Partial<typeof esc>) => set({ escalation: [{ ...esc, ...patch }, ...draft.escalation.slice(1)] });

  const check = () => {
    if (!validHours(draft.conditions.thresholdHours) || (esc && !validHours(esc.afterHours))) return 'Angiv et antal timer mellem 0,25 og 720.';
    if (draft.enabled && !draft.emailEnabled && !draft.inAppEnabled) return 'Vælg mindst én måde at give besked på.';
    if ((!isTimer && !hasRecipients(draft.recipientConfig)) || (esc && !hasRecipients(esc.recipientConfig))) return 'Vælg mindst én modtager.';
    if (draft.schedule.frequency !== 'interval' && !draft.schedule.time) return 'Vælg et klokkeslæt.';
    return '';
  };

  const act = async (fn: () => Promise<void>, failTitle: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast({ variant: 'destructive', title: failTitle, description: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const msg = check();
    setProblem(msg);
    if (msg) return;
    act(async () => {
      onSaved(await saveRule(draft, status.timezone));
      toast({ title: `${rule.name}: gemt` });
    }, 'Kunne ikke gemme');
  };
  const runNow = () =>
    act(async () => {
      await api(`/automation/rules/${rule.id}/run`, 'POST');
      toast({ title: 'Kontrollen er sat i kø', description: 'Resultatet vises under Seneste kørsler.' });
      onRefresh();
    }, 'Kunne ikke starte kontrollen');

  const changeFrequency = (f: RuleSchedule['frequency']) =>
    set({ schedule: f === 'interval' ? { frequency: f, intervalMinutes: isTimer ? 15 : 60 } : { frequency: f, time: draft.schedule.frequency === 'interval' ? '08:00' : draft.schedule.time } });

  return (
    <Card data-testid={`rule-${id}`}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-xl">{rule.name}</CardTitle>
          <Badge variant={rule.enabled ? 'default' : 'secondary'}>{rule.enabled ? 'Slået til' : 'Slået fra'}</Badge>
        </div>
        <CardDescription>{rule.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <fieldset disabled={!canManage || busy} className="min-w-0 space-y-5">
          <div className="flex items-center gap-3">
            <Switch id={`${id}-enabled`} checked={draft.enabled} onCheckedChange={(enabled) => set({ enabled })} />
            <Label htmlFor={`${id}-enabled`}>Slå påmindelsen til</Label>
          </div>
          <div className="grid items-end gap-4 sm:grid-cols-2">
            <HoursInput id={`${id}-hours`} label={isTimer ? 'Giv besked efter (timer)' : 'Giv besked, når tiden har ventet (timer)'} value={draft.conditions.thresholdHours} onChange={(thresholdHours) => set({ conditions: { thresholdHours } })} />
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-freq`}>Hvor ofte skal der kontrolleres?</Label>
              <select id={`${id}-freq`} className={selectClass} value={draft.schedule.frequency} onChange={(e) => changeFrequency(e.target.value as RuleSchedule['frequency'])}>
                <option value="interval">{intervalLabel(draft.schedule.frequency === 'interval' ? draft.schedule.intervalMinutes : isTimer ? 15 : 60)}</option>
                <option value="daily">Én gang om dagen</option>
                <option value="weekdays">Hverdage (mandag–fredag)</option>
              </select>
            </div>
            {draft.schedule.frequency !== 'interval' && (
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-time`}>Klokkeslæt</Label>
                <Input id={`${id}-time`} type="time" value={draft.schedule.time} onChange={(e) => set({ schedule: { ...draft.schedule, time: e.target.value } as RuleSchedule })} />
              </div>
            )}
          </div>

          {isTimer ? <p className="text-sm text-muted-foreground">Beskeden går til den medarbejder, der startede timeren.</p> : (
            <RecipientPicker id={`${id}-to`} value={draft.recipientConfig} onChange={(recipientConfig) => set({ recipientConfig })} approvers={status.approvers} />
          )}

          <fieldset>
            <legend className="mb-2 text-sm font-medium">Giv besked via</legend>
            <div className="flex flex-wrap gap-5">
              <div className="flex items-center gap-2">
                <Checkbox id={`${id}-email`} checked={draft.emailEnabled} onCheckedChange={(v) => set({ emailEnabled: v === true })} />
                <Label htmlFor={`${id}-email`} className="font-normal">E-mail</Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox id={`${id}-app`} checked={draft.inAppEnabled} onCheckedChange={(v) => set({ inAppEnabled: v === true })} />
                <Label htmlFor={`${id}-app`} className="font-normal">Besked i appen</Label>
              </div>
            </div>
          </fieldset>

          {isTimer && (
            <div className="space-y-4 rounded-md border p-4">
              <div className="flex items-center gap-3">
                <Switch id={`${id}-esc`} checked={Boolean(esc)} onCheckedChange={(on) => set({ escalation: on ? [{ afterHours: 2, recipientConfig: { userIds: [], roleCodes: ['leader', 'admin'] } }] : [] })} />
                <Label htmlFor={`${id}-esc`}>Giv også ledere besked, hvis timeren stadig kører</Label>
              </div>
              {esc && (
                <>
                  <div className="sm:max-w-xs">
                    <HoursInput id={`${id}-esc-hours`} label="Yderligere timer efter første besked" value={esc.afterHours} onChange={(afterHours) => setEsc({ afterHours })} />
                  </div>
                  <RecipientPicker id={`${id}-esc-to`} value={esc.recipientConfig} onChange={(recipientConfig) => setEsc({ recipientConfig })} approvers={status.approvers} />
                </>
              )}
            </div>
          )}
        </fieldset>

        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        {rule.enabled && rule.nextRunAt && <p className="text-sm text-muted-foreground">Næste kontrol: {formatTime(rule.nextRunAt, status.timezone)}</p>}
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={busy}>Gem</Button>
            {rule.enabled && <Button variant="outline" onClick={runNow} disabled={busy}>Kontrollér nu</Button>}
          </div>
        )}
      </CardContent>
    </Card>
  );
};

const Automation = () => {
  const { user } = useAuth();
  const canManage = Boolean(user?.capabilities?.manageAutomation);
  const [rules, setRules] = useState<AutomationRule[] | null>(null);
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [runs, setRuns] = useState<AutomationExecution[]>([]);
  const [deliveries, setDeliveries] = useState<AutomationDelivery[]>([]);
  const [error, setError] = useState(false);

  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const [s, e, d, r] = await Promise.all([
        api<AutomationStatus>('/automation/status'),
        api<AutomationExecution[]>('/automation/executions'),
        api<AutomationDelivery[]>('/automation/deliveries'),
        api<AutomationRule[]>('/automation/rules'),
      ]);
      if (mine !== generation.current) return;
      setStatus(s);
      setRuns(e);
      setDeliveries(d);
      setRules(r);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const changeZone = async (timezone: string) => {
    try {
      await api('/automation/timezone', 'PUT', { timezone });
      await refresh();
      toast({ title: 'Tidszone gemt' });
    } catch {
      toast({ variant: 'destructive', title: 'Kunne ikke gemme tidszonen' });
    }
  };
  const retry = async (id: string) => {
    try {
      await api(`/automation/deliveries/${id}/retry`, 'POST');
      toast({ title: 'E-mailen er sat i kø igen' });
    } catch {
      toast({ variant: 'destructive', title: 'E-mailen kan ikke sendes igen' });
    }
    refresh();
  };

  const zones = status && !ZONES.some(([z]) => z === status.timezone) ? [...ZONES, [status.timezone, status.timezone] as [string, string]] : ZONES;

  return (
    <main className="page-container space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Automatisering</h1>
        <p className="mt-1 text-muted-foreground">Automatiske påmindelser om tidsregistrering. Hver påmindelse sendes kun én gang.</p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">Oplysningerne kunne ikke hentes. Vi prøver igen om lidt.</p>}
      {!status && !error && <p className="text-muted-foreground">Indlæser…</p>}
      {status && rules && (
        <div className="max-w-4xl space-y-6">
          <Card>
            <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
              <div className="space-y-2 text-sm">
                <p className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${status.workerOnline ? 'bg-green-600' : 'bg-amber-500'}`} />
                  {status.workerOnline ? 'Baggrundstjenesten kører' : 'Baggrundstjenesten kører ikke. Påmindelser venter, til den startes.'}
                </p>
                {status.emailSimulated && <p className="text-muted-foreground">E-mail er i testtilstand. Der sendes ingen rigtige e-mails.</p>}
                {status.deadJobs > 0 && <p className="text-destructive">{status.deadJobs} opgave(r) fejlede inden for de seneste 7 dage.</p>}
                {!canManage && <p className="text-muted-foreground">Kun administratorer kan ændre indstillingerne.</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="auto-zone">Virksomhedens tidszone</Label>
                <select id="auto-zone" className={selectClass} value={status.timezone} disabled={!canManage} onChange={(e) => changeZone(e.target.value)}>
                  {zones.map(([z, l]) => <option key={z} value={z}>{l}</option>)}
                </select>
              </div>
            </CardContent>
          </Card>

          {rules.map((r) => (
            <RuleCard key={r.ruleType} rule={r} status={status} canManage={canManage} onRefresh={refresh}
              onSaved={(saved) => {
                generation.current += 1;
                setRules((prev) => prev && prev.map((p) => (p.ruleType === saved.ruleType ? saved : p)));
              }} />
          ))}

          <Card data-testid="runs">
            <CardHeader><CardTitle className="text-xl">Seneste kørsler</CardTitle></CardHeader>
            <CardContent>
              {runs.length === 0 && <p className="text-sm text-muted-foreground">Ingen kørsler endnu.</p>}
              <ul className="divide-y">
                {runs.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium">{e.ruleName}</p>
                      <p className="text-muted-foreground">{formatTime(e.startedAt || e.scheduledFor, status.timezone)} · {TRIGGER[e.triggerKind] || e.triggerKind} · Fundet: {e.matchedCount} · Nye beskeder: {e.deliveredCount}</p>
                      {canManage && e.lastError && <p className="break-words text-destructive">{e.lastError}</p>}
                    </div>
                    <Badge variant={e.status === 'failed' ? 'destructive' : 'secondary'}>{EXEC_STATUS[e.status] || e.status}</Badge>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card data-testid="deliveries">
            <CardHeader>
              <CardTitle className="text-xl">Leveringsstatus</CardTitle>
              <CardDescription>Én linje pr. tidsregistrering, modtager og kanal.</CardDescription>
            </CardHeader>
            <CardContent>
              {deliveries.length === 0 && <p className="text-sm text-muted-foreground">Ingen beskeder endnu.</p>}
              <ul className="divide-y">
                {deliveries.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium">{d.ruleName}{d.step !== 'initial' && ' (eskalering)'} → {d.recipientName || 'Ukendt'}</p>
                      <p className="text-muted-foreground">
                        {formatTime(d.createdAt, status.timezone)} · {d.channel === 'email' ? 'E-mail' : 'App'} · Vedrører {d.subjectName || 'ukendt'}
                        {d.channel === 'email' && d.attemptCount > 0 && ` · Forsøg: ${d.attemptCount}`}
                        {d.resolvedAt && d.status !== 'cancelled' && ' · Løst'}
                      </p>
                      {d.nextAttemptAt && <p className="text-muted-foreground">Næste forsøg: {formatTime(d.nextAttemptAt, status.timezone)}</p>}
                      {canManage && d.lastError && d.status !== 'cancelled' && <p className="break-words text-destructive">{d.lastError}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={d.status === 'failed' ? 'destructive' : 'secondary'}>{deliveryLabel(d)}</Badge>
                      {canManage && d.status === 'failed' && !d.resolvedAt && <Button size="sm" variant="outline" onClick={() => retry(d.id)}>Prøv igen</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </main>
  );
};

export default Automation;
