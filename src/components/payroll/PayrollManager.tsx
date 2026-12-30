import React, { useEffect, useState } from 'react';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from '@/hooks/useAuth';
import { TimeEntry, PayrollEntry } from '@/types';
import { toDateInputValue } from '@/utils/dateUtils';
import { Download, FileText, Check, X, Send } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from '@/lib/publicQr';
import { apiBlob, ApiClientError, isApiConfigured } from '@/lib/apiClient';

interface PayrollManagerProps {
  timeEntries: TimeEntry[];
  onPayrollEntryUpdate?: (entry: PayrollEntry) => void;
  onPayrollEntryDelete?: (entryId: string) => void;
}

const PayrollDemoManager: React.FC<PayrollManagerProps> = ({
  timeEntries,
  onPayrollEntryUpdate,
  onPayrollEntryDelete
}) => {
  const { user, hasPermission } = useAuth();
  const [payrollEntries, setPayrollEntries] = useState<PayrollEntry[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState<string>(toDateInputValue(new Date()).substring(0, 7)); // YYYY-MM
  const [notes, setNotes] = useState<string>('');
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [entryToDelete, setEntryToDelete] = useState<string | null>(null);

  // Profile.tsx persists entries under this key; restore them on mount.
  useEffect(() => {
    if (!user) return;
    try {
      const stored = localStorage.getItem(`payroll_entries_${user.id}`);
      if (stored) setPayrollEntries((JSON.parse(stored) as PayrollEntry[]).reverse());
    } catch {
      setPayrollEntries([]);
    }
  }, [user?.id]);

  const handleGeneratePayroll = () => {
    if (!user) {
      toast({
        variant: "destructive",
        title: "Fejl",
        description: "Du skal være logget ind for at generere lønseddel.",
      });
      return;
    }

    const [year, month] = selectedPeriod.split('-');
    const startDate = new Date(parseInt(year), parseInt(month) - 1, 1);
    const endDate = new Date(parseInt(year), parseInt(month), 0, 23, 59, 59, 999);

    const periodEntries = timeEntries.filter(entry => {
      if (entry.status !== 'approved') return false;
      const entryDate = new Date(entry.startTime);
      return entryDate >= startDate && entryDate <= endDate;
    });

    if (periodEntries.length === 0) {
      toast({
        variant: 'destructive',
        title: 'Ingen godkendte timer',
        description: 'Der er ingen godkendte tidsregistreringer i den valgte periode.',
      });
      return;
    }

    const totalMinutes = periodEntries.reduce((sum, entry) => sum + (entry.duration || 0), 0);
    const regularHours = Math.floor(totalMinutes / 60);
    const overtimeHours = Math.floor((totalMinutes % 60) / 30); // Count overtime in 30-minute increments

    const payrollEntry: PayrollEntry = {
      id: `payroll-${Date.now()}`,
      userId: user.id,
      userName: user.name,
      period: selectedPeriod,
      regularHours,
      overtimeHours,
      status: 'draft',
      notes
    };

    setPayrollEntries(prev => [payrollEntry, ...prev]);

    if (onPayrollEntryUpdate) {
      onPayrollEntryUpdate(payrollEntry);
    }

    toast({
      title: "Lønseddel genereret",
      description: "Lønsedlen er blevet genereret og klar til godkendelse.",
    });
  };

  const handleApprovePayroll = (entryId: string) => {
    if (!user) return;

    const updatedEntry: PayrollEntry = {
      ...payrollEntries.find(entry => entry.id === entryId)!,
      status: 'approved',
      approvedBy: user.name,
      approvedAt: new Date().toISOString()
    };

    setPayrollEntries(prev => prev.map(entry => 
      entry.id === entryId ? updatedEntry : entry
    ));

    if (onPayrollEntryUpdate) {
      onPayrollEntryUpdate(updatedEntry);
    }

    toast({
      title: "Lønseddel godkendt",
      description: "Lønsedlen er blevet godkendt og klar til eksport.",
    });
  };

  const handleExportPayroll = (entryId: string) => {
    const entry = payrollEntries.find(entry => entry.id === entryId);
    if (!entry) return;

    const updatedEntry: PayrollEntry = {
      ...entry,
      status: 'exported',
      exportedAt: new Date().toISOString()
    };

    setPayrollEntries(prev => prev.map(e => 
      e.id === entryId ? updatedEntry : e
    ));

    if (onPayrollEntryUpdate) {
      onPayrollEntryUpdate(updatedEntry);
    }

    toast({
      title: "Lønseddel eksporteret",
      description: "Lønsedlen er blevet eksporteret til lønsystemet.",
    });
  };

  const handleSendToEmployee = (entryId: string) => {
    const entry = payrollEntries.find(entry => entry.id === entryId);
    if (!entry || !user) return;

    // In a real app, this would send an email or notification
    // For now, we'll just mark it as sent and show a toast
    const updatedEntry: PayrollEntry = {
      ...entry,
      status: 'exported',
      exportedAt: new Date().toISOString()
    };

    setPayrollEntries(prev => prev.map(e => 
      e.id === entryId ? updatedEntry : e
    ));

    if (onPayrollEntryUpdate) {
      onPayrollEntryUpdate(updatedEntry);
    }

    toast({
      title: "Lønseddel sendt",
      description: `Lønsedlen for ${entry.period} er blevet sendt til ${entry.userName}.`,
    });
  };

  const handleDeletePayroll = (entryId: string) => {
    setEntryToDelete(entryId);
    setShowDeleteDialog(true);
  };

  const confirmDelete = () => {
    if (!entryToDelete) return;

    setPayrollEntries(prev => prev.filter(entry => entry.id !== entryToDelete));

    if (onPayrollEntryDelete) {
      onPayrollEntryDelete(entryToDelete);
    }

    setShowDeleteDialog(false);
    setEntryToDelete(null);

    toast({
      title: "Lønseddel slettet",
      description: "Lønsedlen er blevet slettet.",
    });
  };

  const canManagePayroll = hasPermission('admin');

  return (
    <Card>
      <CardHeader>
        <CardTitle>Lønsedler</CardTitle>
        <CardDescription>
          Generer og administrer lønsedler baseret på godkendte tidsregistreringer
        </CardDescription>
        <p className="text-sm text-muted-foreground">
          Justeringer efter løneksport gemmes kun i API-tilstand. Demoen gemmer ikke en API-justering.
        </p>
      </CardHeader>
      
      <CardContent className="space-y-4">
        {canManagePayroll && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Periode</label>
                <Input
                  type="month"
                  value={selectedPeriod}
                  onChange={(e) => setSelectedPeriod(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Noter</label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Tilføj eventuelle noter til lønsedlen..."
                className="min-h-[100px]"
              />
            </div>

            <Button 
              onClick={handleGeneratePayroll}
              className="w-full"
            >
              <FileText className="h-4 w-4 mr-2" />
              Generer lønseddel
            </Button>
          </div>
        )}

        {payrollEntries.length > 0 && (
          <div className="space-y-4">
            <h3 className="font-medium">Lønsedler</h3>
            <div className="space-y-2">
              {payrollEntries.map(entry => (
                <div 
                  key={entry.id}
                  className="flex items-center justify-between p-3 border rounded-lg"
                >
                  <div>
                    <div className="font-medium">
                      {entry.userName} - {entry.period}
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {entry.regularHours} timer + {entry.overtimeHours} overarbejde
                    </div>
                    <div className="text-sm mt-1">{entry.notes}</div>
                  </div>
                  
                  {canManagePayroll && (
                    <div className="flex gap-2">
                      {entry.status === 'draft' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleApprovePayroll(entry.id)}
                        >
                          <Check className="h-4 w-4" />
                        </Button>
                      )}
                      
                      {entry.status === 'approved' && (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleSendToEmployee(entry.id)}
                            title="Send til medarbejder"
                          >
                            <Send className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleExportPayroll(entry.id)}
                            title="Eksporter til lønsystem"
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                        </>
                      )}
                      
                      {entry.status === 'exported' && (
                        <Badge variant="outline" className="text-xs">
                          Sendt
                        </Badge>
                      )}
                      
                      {entry.status !== 'exported' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeletePayroll(entry.id)}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>

      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Er du sikker på at du vil slette denne lønseddel?</AlertDialogTitle>
            <AlertDialogDescription>
              Denne handling kan ikke fortrydes. Lønsedlen vil blive slettet permanent.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuller</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-destructive text-destructive-foreground">
              Slet
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
};

type Candidate = {
  id: string;
  userName?: string | null;
  startTime: string;
  approvedMinutes: number | null;
  billingStatus?: string | null;
  hourlyRateInternal?: number | null;
  costAmount?: number | null;
};

type PayrollLine = {
  id: string;
  timeEntryId: string;
  userName?: string | null;
  minutes: number;
  hourlyRate?: number | null;
  lineAmount?: number | null;
  billingStatus?: string | null;
  kind?: string | null;
  adjustmentId?: string | null;
};

type AdjustmentRow = {
  id: string;
  domain: string;
  kind: string;
  timeEntryId: string;
  timeEntryUserName?: string | null;
  payrollExportId?: string | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  originalMinutes: number;
  correctedMinutes: number;
  minutesDelta: number;
  reason: string;
  actorUserId: string;
  actorName?: string | null;
  status: string;
  createdAt: string;
  amountDelta?: number | null;
};

type PayrollExportRow = {
  id: string;
  status: string;
  totalMinutes: number;
  totalAmount?: number | null;
  finalizedAt?: string | null;
  lines: PayrollLine[];
};

type PayrollPeriodRow = {
  id: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  exports: PayrollExportRow[];
};

const PayrollApiManager = () => {
  const { user } = useAuth();
  const canSeeCost = Boolean(user?.capabilities?.readCostRates);
  const [periods, setPeriods] = useState<PayrollPeriodRow[]>([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [periodStart, setPeriodStart] = useState(toDateInputValue(new Date()).slice(0, 8) + '01');
  const [periodEnd, setPeriodEnd] = useState(toDateInputValue(new Date()));
  const [error, setError] = useState<string | null>(null);
  const [adjustments, setAdjustments] = useState<AdjustmentRow[]>([]);
  const [adjustmentCandidates, setAdjustmentCandidates] = useState<AdjustmentRow[]>([]);
  const [adjustLine, setAdjustLine] = useState<PayrollLine | null>(null);
  const [adjustMinutes, setAdjustMinutes] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustKind, setAdjustKind] = useState<'correction' | 'reversal'>('correction');

  const selectedPeriod = periods.find((period) => period.id === selectedPeriodId) || periods[0] || null;
  const draft = selectedPeriod?.exports.find((item) => item.status === 'draft') || null;
  const finalized = selectedPeriod?.exports.find((item) => item.status === 'finalized' || item.status === 'sent') || null;
  const activeExport = draft || finalized;

  const loadPeriods = async (preferId?: string) => {
    const rows = await api<PayrollPeriodRow[]>('/payroll-periods');
    setPeriods(rows);
    const nextId = preferId || selectedPeriodId || rows[0]?.id || '';
    setSelectedPeriodId(nextId);
    return rows.find((row) => row.id === nextId) || rows[0] || null;
  };

  const loadCandidates = async (periodId: string) => {
    if (!periodId) {
      setCandidates([]);
      return;
    }
    const rows = await api<Candidate[]>(`/time-entries/payroll-candidates?payrollPeriodId=${periodId}`);
    setCandidates(rows);
    setSelectedIds([]);
  };

  useEffect(() => {
    loadPeriods()
      .then(async (period) => {
        if (period) await loadCandidates(period.id);
        await loadAdjustments();
      })
      .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Lønperioderne kunne ikke hentes'));
    // First load only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAdjustments = async () => {
    const [rows, candidates] = await Promise.all([
      api<AdjustmentRow[]>('/financial-adjustments'),
      api<AdjustmentRow[]>('/financial-adjustments/payroll-candidates'),
    ]);
    setAdjustments(rows);
    setAdjustmentCandidates(candidates);
  };

  const refresh = async (periodId = selectedPeriod?.id) => {
    const period = await loadPeriods(periodId);
    if (period) await loadCandidates(period.id);
    await loadAdjustments();
  };

  const createPeriod = async () => {
    try {
      const created = await api<PayrollPeriodRow>('/payroll-periods', 'POST', { periodStart, periodEnd });
      await refresh(created.id);
      toast({ title: 'Lønperiode oprettet' });
      setError(null);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Lønperioden blev ikke oprettet',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const ensureDraft = async () => {
    if (!selectedPeriod) throw new ApiClientError('Vælg en lønperiode', 400);
    if (draft) return draft;
    return api<PayrollExportRow>('/payroll-exports', 'POST', { payrollPeriodId: selectedPeriod.id });
  };

  const addSelected = async () => {
    try {
      const currentDraft = await ensureDraft();
      await api(`/payroll-exports/${currentDraft.id}/lines`, 'POST', { timeEntryIds: selectedIds });
      await refresh(selectedPeriod?.id);
      toast({ title: 'Godkendte tider er tilføjet til kladden' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Tiderne blev ikke tilføjet',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const removeLine = async (lineId: string) => {
    if (!draft) return;
    try {
      await api(`/payroll-exports/${draft.id}/lines/${lineId}`, 'DELETE');
      await refresh(selectedPeriod?.id);
      toast({ title: 'Linjen er fjernet fra kladden' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Linjen blev ikke fjernet',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const finalize = async () => {
    if (!draft) return;
    try {
      await api(`/payroll-exports/${draft.id}/finalize`, 'POST', {});
      await refresh(selectedPeriod?.id);
      toast({ title: 'Lønperioden er afsluttet' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Lønperioden blev ikke afsluttet',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const correctedPayrollBalance = (line: PayrollLine) => {
    const latest = adjustments.find(
      (row) => row.timeEntryId === line.timeEntryId && (row.domain === 'payroll' || row.domain === 'both')
    );
    return latest ? latest.correctedMinutes : line.minutes;
  };

  const submitAdjustment = async () => {
    if (!adjustLine) return;
    const reason = adjustReason.trim();
    if (!reason) {
      toast({ variant: 'destructive', title: 'Angiv en begrundelse for justeringen' });
      return;
    }
    try {
      await api('/financial-adjustments', 'POST', {
        timeEntryId: adjustLine.timeEntryId,
        domain: 'payroll',
        kind: adjustKind,
        correctedMinutes: adjustKind === 'reversal' ? 0 : Number(adjustMinutes),
        reason,
      });
      setAdjustLine(null);
      setAdjustReason('');
      setAdjustMinutes('');
      await refresh(selectedPeriod?.id);
      toast({ title: 'Justeringen er gemt', description: 'Den oprindelige eksport er uændret.' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Justeringen blev ikke gemt',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const addAdjustmentCandidates = async () => {
    try {
      const currentDraft = await ensureDraft();
      await api(`/payroll-exports/${currentDraft.id}/adjustments`, 'POST', {
        adjustmentIds: adjustmentCandidates.map((row) => row.id),
      });
      await refresh(selectedPeriod?.id);
      toast({ title: 'Justeringer er lagt på kladden' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Justeringerne blev ikke tilføjet',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const downloadCsv = async () => {
    if (!activeExport) return;
    try {
      const blob = await apiBlob(`/payroll-exports/${activeExport.id}/csv`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `loen-${selectedPeriod?.periodStart || 'periode'}-midlertidig.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'CSV blev ikke hentet',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const draftMinutes = draft?.totalMinutes ?? 0;
  const candidateMinutes = candidates
    .filter((row) => selectedIds.includes(row.id))
    .reduce((sum, row) => sum + (row.approvedMinutes || 0), 0);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Lønperioder</CardTitle>
          <CardDescription>
            Opret en periode, læg godkendte tider i en kladde og afslut eksporten. En godkendt tid kan kun ligge på én aktiv lønlinje.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Midlertidig CSV-eksport: økonomi har ikke bekræftet det endelige format. Filen indeholder godkendte minutter og den kostpris, der blev gemt ved godkendelsen. Overarbejde, tillæg og skat er ikke med.
          </p>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">Startdato</label>
              <input
                type="date"
                value={periodStart}
                onChange={(e) => setPeriodStart(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Slutdato</label>
              <input
                type="date"
                value={periodEnd}
                onChange={(e) => setPeriodEnd(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="flex items-end">
              <Button onClick={createPeriod} className="w-full">Opret lønperiode</Button>
            </div>
          </div>
          {periods.length > 0 && (
            <div className="space-y-2">
              <label className="text-sm font-medium">Valgt periode</label>
              <select
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={selectedPeriod?.id || ''}
                onChange={async (e) => {
                  const id = e.target.value;
                  setSelectedPeriodId(id);
                  try {
                    await loadCandidates(id);
                  } catch (err) {
                    setError(err instanceof ApiClientError ? err.message : 'Kandidaterne kunne ikke hentes');
                  }
                }}
              >
                {periods.map((period) => (
                  <option key={period.id} value={period.id}>
                    {period.periodStart} – {period.periodEnd} ({period.status === 'closed' ? 'Lukket' : 'Åben'})
                  </option>
                ))}
              </select>
            </div>
          )}
        </CardContent>
      </Card>

      {selectedPeriod && (
        <Card>
          <CardHeader>
            <CardTitle>Godkendte tider</CardTitle>
            <CardDescription>
              Minutter kommer fra de gemte godkendte registreringer. Valgte kandidater: {candidateMinutes} minutter.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">Ingen godkendte tider klar til løn i perioden.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10"></TableHead>
                    <TableHead>Medarbejder</TableHead>
                    <TableHead>Start</TableHead>
                    <TableHead>Minutter</TableHead>
                    {canSeeCost && <TableHead>Kostpris</TableHead>}
                    {canSeeCost && <TableHead>Beløb</TableHead>}
                    <TableHead>Fakturering</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {candidates.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <Checkbox
                          checked={selectedIds.includes(row.id)}
                          onCheckedChange={(checked) => {
                            setSelectedIds((prev) => (checked ? [...prev, row.id] : prev.filter((id) => id !== row.id)));
                          }}
                        />
                      </TableCell>
                      <TableCell>{row.userName}</TableCell>
                      <TableCell>{row.startTime?.slice(0, 16).replace('T', ' ')}</TableCell>
                      <TableCell>{row.approvedMinutes}</TableCell>
                      {canSeeCost && <TableCell>{row.hourlyRateInternal ?? '—'}</TableCell>}
                      {canSeeCost && <TableCell>{row.costAmount ?? '—'}</TableCell>}
                      <TableCell>{row.billingStatus}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {selectedPeriod.status === 'open' && (
              <Button onClick={addSelected} disabled={selectedIds.length === 0}>
                Tilføj valgte tider til kladde
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {activeExport && (
        <Card>
          <CardHeader>
            <CardTitle>{draft ? 'Kladde' : 'Afsluttet eksport'}</CardTitle>
            <CardDescription>
              Samlet godkendt tid: {activeExport.totalMinutes} minutter
              {canSeeCost && activeExport.totalAmount != null ? ` · Kostbeløb: ${activeExport.totalAmount}` : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Medarbejder</TableHead>
                  <TableHead>Minutter</TableHead>
                  {canSeeCost && <TableHead>Gemt kostpris</TableHead>}
                  {canSeeCost && <TableHead>Beløb</TableHead>}
                  <TableHead>Fakturering</TableHead>
                    {(draft || finalized) && <TableHead></TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeExport.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell>
                        {line.userName}
                        {line.kind === 'adjustment' ? ' · Justering' : ''}
                      </TableCell>
                      <TableCell>{line.minutes}</TableCell>
                      {canSeeCost && <TableCell>{line.hourlyRate ?? '—'}</TableCell>}
                      {canSeeCost && <TableCell>{line.lineAmount ?? '—'}</TableCell>}
                      <TableCell>{line.billingStatus}</TableCell>
                      {draft && (
                        <TableCell>
                          <Button variant="ghost" size="sm" onClick={() => removeLine(line.id)}>Fjern</Button>
                        </TableCell>
                      )}
                      {finalized && line.kind !== 'adjustment' && (
                        <TableCell>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setAdjustLine(line);
                              setAdjustKind('correction');
                              setAdjustMinutes(String(correctedPayrollBalance(line)));
                              setAdjustReason('');
                            }}
                          >
                            Justér
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            <div className="flex flex-wrap gap-2">
              {draft && (
                <Button onClick={finalize} disabled={draft.lines.length === 0}>
                  Afslut og eksportér
                </Button>
              )}
              <Button variant="outline" onClick={downloadCsv}>
                <Download className="h-4 w-4 mr-2" />
                Hent midlertidig CSV
              </Button>
            </div>
            {finalized && (
              <Badge variant="outline">Eksporteret · {draftMinutes === 0 ? activeExport.totalMinutes : activeExport.totalMinutes} minutter</Badge>
            )}
          </CardContent>
        </Card>
      )}

      {adjustLine && (
        <Card>
          <CardHeader>
            <CardTitle>Justér eksporteret tid</CardTitle>
            <CardDescription>
              Original eksport: {adjustLine.userName} · {adjustLine.minutes} minutter. Korrigeret saldo: {correctedPayrollBalance(adjustLine)} minutter. Den afsluttede eksport ændres ikke.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={adjustKind === 'reversal'}
                onChange={(e) => setAdjustKind(e.target.checked ? 'reversal' : 'correction')}
              />
              Fuld tilbageførsel
            </label>
            {adjustKind !== 'reversal' && (
              <div className="space-y-2">
                <label className="text-sm font-medium">Korrigerede minutter</label>
                <Input value={adjustMinutes} onChange={(e) => setAdjustMinutes(e.target.value)} />
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium">Begrundelse</label>
              <Textarea value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <Button onClick={submitAdjustment}>Gem justering</Button>
              <Button variant="ghost" onClick={() => setAdjustLine(null)}>Annuller</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {selectedPeriod?.status === 'open' && adjustmentCandidates.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Åbne lønjusteringer</CardTitle>
            <CardDescription>Kun differencen kan eksporteres senere, og kun via justeringen.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {adjustmentCandidates.map((row) => (
              <div key={row.id} className="rounded-lg border p-3 text-sm">
                <div className="font-medium">{row.timeEntryUserName || row.timeEntryId}</div>
                <div>Original {row.originalMinutes} min · rettet {row.correctedMinutes} min · difference {row.minutesDelta} min</div>
                <div>Begrundelse: {row.reason}</div>
                <div>Aktør: {row.actorName || row.actorUserId}</div>
              </div>
            ))}
            <Button onClick={addAdjustmentCandidates}>Tilføj justeringer til kladde</Button>
          </CardContent>
        </Card>
      )}

      {adjustments.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Justeringer</CardTitle>
            <CardDescription>Hver justering har begrundelse, aktør og henvisning til originalen.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {adjustments.map((row) => (
              <div key={row.id} className="rounded-lg border p-3 text-sm space-y-1">
                <div className="font-medium">{row.timeEntryUserName || 'Tidsregistrering'} · {row.kind === 'reversal' ? 'Tilbageførsel' : 'Rettelse'}</div>
                <div>Original tid: {row.timeEntryId}</div>
                {row.payrollExportId && <div>Løneksport: {row.payrollExportId}</div>}
                {row.invoiceNumber && <div>Faktura: {row.invoiceNumber}</div>}
                <div>Original {row.originalMinutes} min · justeret {row.correctedMinutes} min</div>
                <div>Begrundelse: {row.reason}</div>
                <div>Aktør: {row.actorName || row.actorUserId}</div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
};

const PayrollManager: React.FC<PayrollManagerProps> = (props) => {
  if (isApiConfigured()) return <PayrollApiManager />;
  return <PayrollDemoManager {...props} />;
};

export default PayrollManager;

 