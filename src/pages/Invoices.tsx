import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { useInvoices } from '@/hooks/useInvoices';
import { useAuth } from '@/hooks/useAuth';
import { Textarea } from '@/components/ui/textarea';
import { formatCurrency } from '@/utils/currencyUtils';
import { formatDate } from '@/utils/dateUtils';
import { generateInvoicePdf } from '@/utils/invoicePdf';
import { Invoice } from '@/types';
import { FileText, Download, Search, Eye, Archive } from 'lucide-react';
import InvoicePreview from '@/components/invoice/InvoicePreview';
import { isApiConfigured } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';
import { toast } from '@/components/ui/use-toast';

const statusLabels: Record<string, string> = {
  draft: 'Kladde',
  pending_approval: 'Til gennemgang',
  finalized: 'Færdiggjort',
  sent: 'Sendt',
  paid: 'Betalt',
  overdue: 'Forfaldet',
  void: 'Annulleret',
};

const statusVariants: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  draft: 'outline',
  pending_approval: 'outline',
  finalized: 'default',
  sent: 'secondary',
  paid: 'default',
  overdue: 'destructive',
  void: 'destructive',
};

type DelayReason = 'missing_hours' | 'awaiting_customer_po' | 'dispute' | 'missing_parts_price' | 'other';

type UninvoicedItem = {
  id: string;
  description: string;
  customerId: string | null;
  customerName?: string | null;
  quantity: number;
  unit: string;
  amount: number;
  saleLineId?: string | null;
  source?: { sourceType?: string; sourceId?: string; timeEntryId?: string | null; saleLineId?: string | null };
};

type OverviewItem = UninvoicedItem & {
  ageDays?: number;
  delay?: { reason: string; note?: string | null; actorName?: string | null; recordedAt?: string } | null;
};

type Overview = {
  count: number;
  totalAmount: number;
  items: OverviewItem[];
};

const DELAY_LABELS: Record<DelayReason, string> = {
  missing_hours: 'Mangler timer',
  awaiting_customer_po: 'Afventer kundens PO',
  dispute: 'Uenighed',
  missing_parts_price: 'Mangler reservedelspris',
  other: 'Andet',
};

type AdjustmentRow = {
  id: string;
  timeEntryId: string;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  originalMinutes: number;
  correctedMinutes: number;
  minutesDelta: number;
  billingOriginalMinutes?: number | null;
  billingMinutesDelta?: number | null;
  reason: string;
  actorUserId: string;
  actorName?: string | null;
  kind: string;
};

const Invoices: React.FC = () => {
  const navigate = useNavigate();
  const apiMode = isApiConfigured();
  const { user } = useAuth();
  const canAdjust = Boolean(user?.capabilities?.exportPayroll || user?.capabilities?.manageRates || user?.role === 'admin');
  const { invoices, addInvoice, finalizeInvoice, createCreditNote, reloadFromApi } = useInvoices();
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [showViewDialog, setShowViewDialog] = useState(false);
  const [uninvoiced, setUninvoiced] = useState<UninvoicedItem[]>([]);
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [saleCustomerName, setSaleCustomerName] = useState('');
  const [adjustments, setAdjustments] = useState<AdjustmentRow[]>([]);
  const [billingAdjustMinutes, setBillingAdjustMinutes] = useState('');
  const [billingAdjustReason, setBillingAdjustReason] = useState('');
  const [billingAdjustTimeEntryId, setBillingAdjustTimeEntryId] = useState('');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [delayReason, setDelayReason] = useState<Record<string, DelayReason>>({});
  const [delayNote, setDelayNote] = useState<Record<string, string>>({});
  const [savingDelayId, setSavingDelayId] = useState<string | null>(null);

  const filteredInvoices = useMemo(() => {
    let result = invoices;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        inv =>
          inv.customerName.toLowerCase().includes(q) ||
          inv.id.toLowerCase().includes(q) ||
          (inv.invoiceNumber || '').toLowerCase().includes(q) ||
          formatDate(inv.date).toLowerCase().includes(q) ||
          inv.date.includes(q.replace(/\./g, '-').replace(/\//g, '-'))
      );
    }

    if (dateFrom) {
      const from = new Date(`${dateFrom}T00:00:00`);
      from.setHours(0, 0, 0, 0);
      result = result.filter(inv => new Date(inv.date) >= from);
    }
    if (dateTo) {
      const to = new Date(`${dateTo}T00:00:00`);
      to.setHours(23, 59, 59, 999);
      result = result.filter(inv => new Date(inv.date) <= to);
    }

    return result;
  }, [invoices, searchQuery, dateFrom, dateTo]);

  const openView = (inv: Invoice) => {
    setSelectedInvoice(inv);
    const timeLines = inv.items.filter((item) => item.timeEntryId);
    setBillingAdjustTimeEntryId(timeLines.length === 1 ? timeLines[0].timeEntryId || '' : '');
    setBillingAdjustMinutes('');
    setBillingAdjustReason('');
    setShowViewDialog(true);
  };

  const handleDownloadPdf = (inv: Invoice) => {
    generateInvoicePdf(inv);
  };

  const loadUninvoiced = async () => {
    if (!apiMode) return;
    try {
      const rows = await api<UninvoicedItem[]>('/billing/uninvoiced');
      setUninvoiced(rows);
    } catch {
      setUninvoiced([]);
    }
  };

  const loadOverview = async () => {
    if (!apiMode) return;
    try {
      const data = await api<Overview>('/billing/uninvoiced-overview');
      setOverview(data);
    } catch {
      setOverview(null);
    }
  };

  const loadAdjustments = async () => {
    if (!apiMode) return;
    try {
      const rows = await api<AdjustmentRow[]>('/financial-adjustments');
      setAdjustments(rows);
    } catch {
      setAdjustments([]);
    }
  };

  useEffect(() => {
    loadUninvoiced();
    loadOverview();
    loadAdjustments();
  }, [apiMode, invoices.length]);

  const saveDelay = async (sourceId: string) => {
    const reason = delayReason[sourceId];
    if (!reason) return;
    setSavingDelayId(sourceId);
    try {
      await api(`/billing/uninvoiced/${sourceId}/delay`, 'POST', {
        reason,
        note: delayNote[sourceId] || undefined,
      });
      await loadOverview();
      toast({ title: 'Forsinkelsesårsag gemt', description: 'Årsag, aktør og tidspunkt er registreret.' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Årsagen blev ikke gemt',
        description: err instanceof Error ? err.message : 'Kilden er måske allerede faktureret.',
      });
    } finally {
      setSavingDelayId(null);
    }
  };

  const createDraftFromSources = async () => {
    const chosen = uninvoiced.filter((row) => selectedSources.includes(row.id));
    if (!chosen.length) {
      toast({ variant: 'destructive', title: 'Fejl', description: 'Vælg mindst én godkendt kilde.' });
      return;
    }
    const saleCustomer = chosen.find((row) => !row.customerId);
    if (saleCustomer && !saleCustomerName.trim()) {
      toast({ variant: 'destructive', title: 'Fejl', description: 'Angiv kunden for salget før kladden oprettes.' });
      return;
    }
    try {
      await addInvoice({
        customerId: chosen[0].customerId || undefined,
        customerName: chosen[0].customerName || saleCustomerName.trim() || 'Kunde',
        items: chosen.map((row) => ({
          id: row.id,
          type: row.unit === 'minute' ? 'time' : 'part',
          description: row.description,
          quantity: row.quantity,
          unitPrice: row.amount,
          totalPrice: row.amount,
          billableItemId: row.saleLineId || row.source?.saleLineId ? undefined : row.id,
          timeEntryId: row.source?.timeEntryId || undefined,
          source: row.saleLineId || row.source?.saleLineId
            ? { saleLineId: row.saleLineId || row.source?.saleLineId, sourceId: row.source?.sourceId }
            : undefined,
        })),
        subtotal: chosen.reduce((sum, row) => sum + row.amount, 0),
        vat: 0,
        total: chosen.reduce((sum, row) => sum + row.amount, 0),
      });
      setSelectedSources([]);
      await loadUninvoiced();
      await loadOverview();
      toast({ title: 'Kladde oprettet', description: 'Fakturaen er gemt som kladde og kan gennemgås før færdiggørelse.' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Kladde kunne ikke oprettes',
        description: err instanceof Error ? err.message : 'Kilden kan allerede være faktureret.',
      });
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <main className="flex-1 page-container py-8">
        <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">Fakturaer</h1>
            <p className="text-muted-foreground">
              Oversigt over alle fakturaer. Download PDF eller se detaljer.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => navigate('/arkiv')}>
              <Archive className="h-4 w-4 mr-2" />
              Arkiv
            </Button>
            <Button variant="outline" onClick={() => navigate('/dashboard?tab=offers')}>
              <FileText className="h-4 w-4 mr-2" />
              Til tilbud
            </Button>
          </div>
        </div>

        {apiMode && (
          <Card className="mb-6">
            <CardHeader>
              <CardTitle>Klar til fakturering</CardTitle>
              <CardDescription>
                Godkendte kilder, der endnu ikke er faktureret. En kilde kan kun komme på én kladde eller faktura.
                Kladden bliver liggende til gennemgang. Moms og bogføring afgøres i det eksterne regnskabssystem.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {overview && (
                <p className="text-sm text-muted-foreground" data-testid="uninvoiced-overview-total">
                  Åben total: {formatCurrency(overview.totalAmount)} · {overview.count} kilder
                </p>
              )}
              {uninvoiced.length === 0 ? (
                <p className="text-sm text-muted-foreground">Ingen godkendte kilder klar til fakturering.</p>
              ) : (
                uninvoiced.map((row) => {
                  const extra = overview?.items.find((item) => item.id === row.id);
                  return (
                    <div key={row.id} className="rounded-lg border p-3 space-y-3" data-testid={`uninvoiced-source-${row.id}`}>
                      <label className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-start gap-3 min-w-0">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={selectedSources.includes(row.id)}
                            onChange={(e) => {
                              setSelectedSources((prev) =>
                                e.target.checked ? [...prev, row.id] : prev.filter((id) => id !== row.id)
                              );
                            }}
                          />
                          <div className="min-w-0">
                            <div className="font-medium break-words">{row.description}</div>
                            <div className="text-sm text-muted-foreground break-words">
                              {row.customerName || 'Kunde'} · {row.source?.sourceType === 'time' ? 'Tidsregistrering' : 'Materiale'}
                              {row.source?.sourceId ? ` · ${row.source.sourceId}` : ''}
                              {extra?.ageDays != null ? ` · ${extra.ageDays} dage` : ''}
                            </div>
                            {extra?.delay && (
                              <div className="text-sm" data-testid={`delay-saved-${row.id}`}>
                                Forsinkelse: {DELAY_LABELS[extra.delay.reason as DelayReason] || extra.delay.reason}
                                {extra.delay.note ? ` · ${extra.delay.note}` : ''}
                                {extra.delay.actorName ? ` · ${extra.delay.actorName}` : ''}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="font-medium">{formatCurrency(row.amount)}</div>
                      </label>
                      {Boolean(user?.capabilities?.manageInvoices) && (
                        <div className="flex flex-col sm:flex-row gap-2">
                          <select
                            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                            value={delayReason[row.id] || ''}
                            onChange={(e) => setDelayReason((prev) => ({ ...prev, [row.id]: e.target.value as DelayReason }))}
                            aria-label="Forsinkelsesårsag"
                          >
                            <option value="">Vælg forsinkelsesårsag</option>
                            {Object.entries(DELAY_LABELS).map(([value, label]) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                          <Input
                            value={delayNote[row.id] || ''}
                            onChange={(e) => setDelayNote((prev) => ({ ...prev, [row.id]: e.target.value }))}
                            placeholder="Note"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!delayReason[row.id] || savingDelayId === row.id}
                            onClick={() => saveDelay(row.id)}
                          >
                            Gem årsag
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              {uninvoiced.some((row) => selectedSources.includes(row.id) && !row.customerId) && (
                <Input
                  value={saleCustomerName}
                  onChange={(e) => setSaleCustomerName(e.target.value)}
                  placeholder="Kundenavn til salget"
                />
              )}
              <Button onClick={createDraftFromSources} disabled={selectedSources.length === 0}>
                Opret kladde
              </Button>
            </CardContent>
          </Card>
        )}

        {!apiMode && (
          <Card>
            <CardHeader>
              <CardTitle>Justeringer</CardTitle>
              <CardDescription>
                Justeringer efter fakturering gemmes kun i API-tilstand. Demoen gemmer ikke en API-justering.
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {apiMode && adjustments.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Justeringer</CardTitle>
              <CardDescription>Original, justering, begrundelse og aktør.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {adjustments.map((row) => (
                <div key={row.id} className="rounded-lg border p-3 text-sm space-y-1">
                  <div className="font-medium">Original tid: {row.timeEntryId}</div>
                  {row.invoiceNumber && <div>Faktura: {row.invoiceNumber}</div>}
                  <div>Original {row.billingOriginalMinutes ?? row.originalMinutes} min · justeret {row.correctedMinutes} min · difference {row.billingMinutesDelta ?? row.minutesDelta} min</div>
                  <div>Begrundelse: {row.reason}</div>
                  <div>Aktør: {row.actorName || row.actorUserId}</div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <CardTitle className="flex items-center gap-2">
                <FileText className="h-5 w-5" />
                Fakturaarkiv
              </CardTitle>
              <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                <div className="relative w-full max-w-sm">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Søg kunde, fakturanr eller dato..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <div className="flex gap-2 items-center flex-wrap">
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="max-w-[140px]"
                    title="Fra dato"
                  />
                  <span className="text-muted-foreground text-sm">–</span>
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="max-w-[140px]"
                    title="Til dato"
                  />
                  {(dateFrom || dateTo) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => { setDateFrom(''); setDateTo(''); }}
                    >
                      Ryd dato
                    </Button>
                  )}
                </div>
              </div>
            </div>
            <CardDescription>
              {dateFrom || dateTo || searchQuery ? (
                <>
                  {filteredInvoices.length} af {invoices.length} faktura{invoices.length !== 1 ? 'er' : ''}
                </>
              ) : (
                <>
                  {invoices.length} faktura{invoices.length !== 1 ? 'er' : ''} i arkivet
                </>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {filteredInvoices.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground">
                <FileText className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Ingen fakturaer endnu.</p>
                <p className="text-sm mt-1">
                  Opret en faktura fra et accepteret tilbud eller fra en godkendt opgave.
                </p>
                <Button className="mt-4" onClick={() => navigate('/dashboard?tab=offers')}>
                  Gå til tilbud
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredInvoices.map(inv => (
                  <div
                    key={inv.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border p-4 hover:bg-muted/30"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{inv.customerName}</div>
                      <div className="text-sm text-muted-foreground">
                        {inv.invoiceNumber || inv.id} · {formatDate(inv.date)}
                        {inv.kind === 'credit_note' ? ' · Kreditnota' : ''}
                      </div>
                      {inv.offerId && (
                        <div className="text-xs text-muted-foreground mt-1">Fra tilbud</div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3 flex-shrink-0">
                      <Badge variant={statusVariants[inv.status] || 'outline'}>
                        {statusLabels[inv.status] || inv.status}
                      </Badge>
                      <span className="font-semibold whitespace-nowrap">{formatCurrency(inv.total)}</span>
                      <Button variant="ghost" size="sm" onClick={() => openView(inv)}>
                        <Eye className="h-4 w-4 mr-1" />
                        Se
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => handleDownloadPdf(inv)}>
                        <Download className="h-4 w-4 mr-1" />
                        PDF
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </main>

      <Dialog open={showViewDialog} onOpenChange={setShowViewDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Faktura {selectedInvoice?.invoiceNumber || selectedInvoice?.id}</DialogTitle>
          </DialogHeader>
          {selectedInvoice && (
            <div className="space-y-4">
              {selectedInvoice.reviewNote && (
                <p className="text-sm text-muted-foreground">{selectedInvoice.reviewNote}</p>
              )}
              <InvoicePreview
                customerName={selectedInvoice.customerName}
                invoiceDate={selectedInvoice.date}
                dueDate={selectedInvoice.dueDate}
                items={selectedInvoice.items}
                subtotal={selectedInvoice.subtotal}
                vat={selectedInvoice.vat}
                total={selectedInvoice.total}
                notes={selectedInvoice.notes}
                title=""
                description=""
              />
              {selectedInvoice.items.some((item) => item.source?.sourceId || item.timeEntryId) && (
                <div className="space-y-1 text-sm">
                  <div className="font-medium">Kilder</div>
                  {selectedInvoice.items.map((item) => (
                    <div key={item.id} className="text-muted-foreground">
                      {item.description}: {item.timeEntryId || item.source?.sourceId || item.partId}
                      {item.timeEntryId && (
                        <>
                          {' '}
                          <button className="underline" onClick={() => navigate('/tidsregistrering')}>
                            Åbn tidsregistrering
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {(selectedInvoice.status === 'draft' || selectedInvoice.status === 'pending_approval') && apiMode && (
                <Button
                  className="w-full"
                  onClick={async () => {
                    await finalizeInvoice(selectedInvoice.id);
                    const refreshed = (await api<Invoice[]>('/invoices')).find((row) => row.id === selectedInvoice.id);
                    if (refreshed) setSelectedInvoice({ ...selectedInvoice, ...refreshed, items: selectedInvoice.items });
                    await reloadFromApi();
                    await loadUninvoiced();
                    setShowViewDialog(false);
                    toast({ title: 'Faktura færdiggjort', description: 'Fakturaen er låst. Rettelser sker med kreditnota.' });
                  }}
                >
                  Gennemgå og færdiggør
                </Button>
              )}
              {selectedInvoice.status === 'finalized' && selectedInvoice.kind !== 'credit_note' && apiMode && (
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={async () => {
                    const credit = await createCreditNote(selectedInvoice.id);
                    if (credit) await finalizeInvoice(credit.id);
                    await reloadFromApi();
                    await loadUninvoiced();
                    setShowViewDialog(false);
                    toast({ title: 'Kreditnota oprettet', description: 'Den færdiggjorte faktura er uændret. Kilderne kan faktureres igen efter kreditnotaen.' });
                  }}
                >
                  Opret kreditnota
                </Button>
              )}
              {selectedInvoice.status === 'finalized' && selectedInvoice.kind !== 'credit_note' && apiMode && canAdjust && (
                <div className="space-y-2 rounded-lg border p-3">
                  <div className="font-medium">Registrer faktureringsjustering</div>
                  <p className="text-sm text-muted-foreground">
                    Fakturaen og de fakturerede linjer ændres ikke. Rettelsen gemmes som en særskilt justering.
                  </p>
                  <label className="text-sm font-medium" htmlFor="billing-adjust-line">Tidslinje der rettes</label>
                  <select
                    id="billing-adjust-line"
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={billingAdjustTimeEntryId}
                    onChange={(e) => setBillingAdjustTimeEntryId(e.target.value)}
                  >
                    <option value="">Vælg tidslinje</option>
                    {selectedInvoice.items.filter((item) => item.timeEntryId).map((item) => (
                      <option key={item.id} value={item.timeEntryId}>
                        {item.description} · {item.timeEntryId}
                      </option>
                    ))}
                  </select>
                  <Input
                    value={billingAdjustMinutes}
                    onChange={(e) => setBillingAdjustMinutes(e.target.value)}
                    placeholder="Korrigerede minutter"
                  />
                  <Textarea
                    value={billingAdjustReason}
                    onChange={(e) => setBillingAdjustReason(e.target.value)}
                    placeholder="Begrundelse"
                  />
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={async () => {
                      const timeEntryId = billingAdjustTimeEntryId;
                      if (!timeEntryId) {
                        toast({ variant: 'destructive', title: 'Vælg den tidslinje der skal rettes' });
                        return;
                      }
                      if (!billingAdjustReason.trim()) {
                        toast({ variant: 'destructive', title: 'Angiv en begrundelse' });
                        return;
                      }
                      try {
                        await api('/financial-adjustments', 'POST', {
                          timeEntryId,
                          domain: 'billing',
                          kind: 'correction',
                          correctedMinutes: Number(billingAdjustMinutes),
                          reason: billingAdjustReason.trim(),
                        });
                        setBillingAdjustMinutes('');
                        setBillingAdjustReason('');
                        await loadAdjustments();
                        await loadUninvoiced();
                        const refreshed = await api<{ status: Invoice['status']; invoiceNumber?: string | null; total: number; subtotal: number }>(`/invoices/${selectedInvoice.id}`);
                        // API lines use lineTotal. Keep the already mapped preview so the finalized invoice stays readable and unchanged.
                        setSelectedInvoice({
                          ...selectedInvoice,
                          status: refreshed.status,
                          invoiceNumber: refreshed.invoiceNumber,
                          total: refreshed.total,
                          subtotal: refreshed.subtotal,
                          items: selectedInvoice.items,
                        });
                        toast({ title: 'Justeringen er gemt', description: 'Den færdiggjorte faktura er uændret.' });
                      } catch (err) {
                        toast({
                          variant: 'destructive',
                          title: 'Justeringen blev ikke gemt',
                          description: err instanceof Error ? err.message : undefined,
                        });
                      }
                    }}
                  >
                    Gem faktureringsjustering
                  </Button>
                </div>
              )}
              <Button onClick={() => handleDownloadPdf(selectedInvoice)} className="w-full">
                <Download className="h-4 w-4 mr-2" />
                Download PDF
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Invoices;
