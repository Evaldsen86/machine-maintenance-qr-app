import { useState, useCallback, useEffect } from 'react';
import { Invoice, InvoiceItem } from '@/types';
import { isApiConfigured } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';
import { useAuth } from '@/hooks/useAuth';
import { displayInvoiceLine } from '@/utils/invoiceLineDisplay';
import { selectInvoiceSources } from '@/utils/invoiceSourceMatch';

const STORAGE_KEY = 'invoices';

type ApiInvoice = {
  id: string;
  customerId: string;
  customerName: string;
  invoiceNumber?: string | null;
  kind?: 'invoice' | 'credit_note';
  status: Invoice['status'];
  creditsInvoiceId?: string | null;
  date: string;
  dueDate?: string | null;
  subtotal: number;
  vat: number;
  total: number;
  notes?: string | null;
  createdAt: string;
  reviewNote?: string | null;
  items: Array<{
    id: string;
    type?: InvoiceItem['type'];
    description: string;
    quantity: number;
    unit?: string;
    unitPrice: number;
    lineTotal: number;
    timeEntryId?: string | null;
    partId?: string | null;
    billableItemId?: string | null;
    source?: InvoiceItem['source'];
  }>;
};

const loadInvoices = (): Invoice[] => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? (JSON.parse(stored) as Invoice[]) : [];
  } catch {
    return [];
  }
};

const mapApiInvoice = (row: ApiInvoice): Invoice => ({
  id: row.id,
  customerId: row.customerId,
  customerName: row.customerName,
  date: row.date,
  dueDate: row.dueDate || row.date,
  status: row.status,
  items: (row.items || []).map((item) => {
    const display = displayInvoiceLine(item);
    return {
    id: item.id,
    type: item.type || (item.timeEntryId ? 'time' : 'part'),
    description: item.description,
    quantity: display.quantity,
    unitPrice: display.unitPrice,
    totalPrice: display.totalPrice,
    timeEntryId: item.timeEntryId || undefined,
    partId: item.partId || undefined,
    billableItemId: item.billableItemId || undefined,
    source: item.source || undefined,
    };
  }),
  subtotal: row.subtotal,
  vat: row.vat,
  total: row.total,
  notes: row.notes || undefined,
  createdAt: row.createdAt,
  invoiceNumber: row.invoiceNumber,
  kind: row.kind,
  creditsInvoiceId: row.creditsInvoiceId,
  reviewNote: row.reviewNote,
});

export const useInvoices = () => {
  const apiMode = isApiConfigured();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>(apiMode ? [] : loadInvoices());

  const persist = useCallback((next: Invoice[]) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setInvoices(next);
  }, []);

  const reloadFromApi = useCallback(async () => {
    const rows = await api<ApiInvoice[]>('/invoices');
    setInvoices(rows.map(mapApiInvoice));
  }, []);

  useEffect(() => {
    if (!apiMode) return;
    if (authLoading) return;
    if (!isAuthenticated) {
      setInvoices([]);
      return;
    }
    reloadFromApi().catch(() => setInvoices([]));
  }, [apiMode, authLoading, isAuthenticated, reloadFromApi]);

  const addInvoice = useCallback(async (invoice: Partial<Invoice> & Pick<Invoice, 'customerName' | 'items' | 'subtotal' | 'vat' | 'total'>) => {
    if (apiMode) {
      const billableItemIds = (invoice.items || [])
        .map((item) => item.billableItemId)
        .filter((id): id is string => Boolean(id));
      const saleLineIds = (invoice.items || [])
        .map((item) => item.source?.saleLineId)
        .filter((id): id is string => Boolean(id));
      let created: ApiInvoice;
      if (billableItemIds.length || saleLineIds.length) {
        created = await api<ApiInvoice>('/invoices/drafts', 'POST', {
          billableItemIds,
          saleLineIds,
          customerId: invoice.customerId && invoice.customerId.length === 36 ? invoice.customerId : undefined,
          customerName: invoice.customerName,
          notes: invoice.notes,
        });
      } else {
        const uninvoiced = await api<Array<{
          id: string;
          saleLineId?: string | null;
          description?: string;
          quantity?: number;
          source?: {
            timeEntryId?: string | null;
            sourceId?: string;
            timeEntryPartId?: string | null;
            stockMovementId?: string | null;
            saleLineId?: string | null;
            offerId?: string | null;
            movementSourceId?: string | null;
            inventoryPartId?: string | null;
          };
        }>>('/billing/uninvoiced');
        const items = invoice.items || [];
        const offerOnly = Boolean(invoice.offerId) && items.every((item) => !item.timeEntryId && !item.partId && !item.billableItemId);
        const selection = selectInvoiceSources(uninvoiced, items, {
          offerId: offerOnly ? invoice.offerId : undefined,
        });
        if (!selection.complete || !selection.matched.length) {
          throw new Error(
            offerOnly
              ? 'Tilbuddet kan kun faktureres, når hver reservedel matcher et ubrugt salg. Tilbudslinjer uden fakturerbar kilde faktureres ikke.'
              : 'Fakturaen skal oprettes fra en godkendt fakturerbar kilde.'
          );
        }
        const matched = selection.matched;
        const matchedSales = matched.filter((row) => row.saleLineId || row.source?.saleLineId);
        const matchedItems = matched.filter((row) => !row.saleLineId && !row.source?.saleLineId);
        created = await api<ApiInvoice>('/invoices/drafts', 'POST', {
          billableItemIds: matchedItems.map((row) => row.id),
          saleLineIds: matchedSales.map((row) => row.saleLineId || row.source?.saleLineId || row.id),
          customerName: invoice.customerName,
          notes: invoice.notes,
        });
      }
      await reloadFromApi();
      return mapApiInvoice(created);
    }

    const newInvoice: Invoice = {
      customerId: invoice.customerId || 'default',
      customerName: invoice.customerName,
      date: invoice.date || new Date().toISOString(),
      dueDate: invoice.dueDate || new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      status: invoice.status || 'draft',
      items: invoice.items,
      subtotal: invoice.subtotal,
      vat: invoice.vat,
      total: invoice.total,
      notes: invoice.notes,
      offerId: invoice.offerId,
      taskId: invoice.taskId,
      machineId: invoice.machineId,
      id: invoice.id || `inv-${Date.now()}`,
      createdAt: invoice.createdAt || new Date().toISOString(),
    };
    persist([newInvoice, ...loadInvoices()]);
    return newInvoice;
  }, [apiMode, persist, reloadFromApi]);

  const updateInvoice = useCallback(async (id: string, updates: Partial<Invoice>) => {
    if (apiMode) {
      const current = invoices.find((inv) => inv.id === id);
      if (current && current.status !== 'draft' && current.status !== 'pending_approval') {
        throw new Error('Færdiggjorte fakturaer kan ikke redigeres. Brug en kreditnota.');
      }
      await api(`/invoices/${id}`, 'PATCH', { notes: updates.notes, dueDate: updates.dueDate?.slice(0, 10) });
      await reloadFromApi();
      return;
    }
    persist(loadInvoices().map(inv => inv.id === id ? { ...inv, ...updates } : inv));
  }, [apiMode, invoices, persist, reloadFromApi]);

  const finalizeInvoice = useCallback(async (id: string) => {
    if (!apiMode) {
      persist(loadInvoices().map(inv => inv.id === id ? { ...inv, status: 'finalized' } : inv));
      return;
    }
    await api(`/invoices/${id}/finalize`, 'POST', {});
    await reloadFromApi();
  }, [apiMode, persist, reloadFromApi]);

  const createCreditNote = useCallback(async (id: string) => {
    if (!apiMode) return null;
    const created = await api<ApiInvoice>(`/invoices/${id}/credit-notes`, 'POST', {});
    await reloadFromApi();
    return mapApiInvoice(created);
  }, [apiMode, reloadFromApi]);

  const getInvoiceById = useCallback((id: string) => {
    return invoices.find(inv => inv.id === id);
  }, [invoices]);

  const getInvoicesByOffer = useCallback((offerId: string) => {
    return invoices.filter(inv => inv.offerId === offerId);
  }, [invoices]);

  return {
    invoices,
    addInvoice,
    updateInvoice,
    finalizeInvoice,
    createCreditNote,
    reloadFromApi,
    getInvoiceById,
    getInvoicesByOffer,
  };
};
