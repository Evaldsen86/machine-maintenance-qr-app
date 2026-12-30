import { useState, useEffect, useCallback } from 'react';
import { InventoryMovement, InventoryPart, InventoryReservation, InventorySaleLine } from '@/types';
import * as invDb from '@/lib/inventoryDb';
import { isApiConfigured } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';
import { toast } from '@/components/ui/use-toast';
import { useAuth } from '@/hooks/useAuth';

const STORAGE_KEY = 'inventory_parts';
const SALES_KEY = 'inventory_sale_lines';

export type InventorySaleMeta = {
  unitSalePrice: number;
  lineTotal: number;
  partName: string;
  partNumber: string;
  source?: 'offer' | 'direct';
  offerId?: string;
};

export const useInventory = () => {
  const apiMode = isApiConfigured();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [parts, setParts] = useState<InventoryPart[]>([]);
  const [saleLines, setSaleLines] = useState<InventorySaleLine[]>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [reservations, setReservations] = useState<InventoryReservation[]>([]);
  const [useIndexedDb, setUseIndexedDb] = useState(false);

  const persistSalesLs = useCallback((lines: InventorySaleLine[]) => {
    localStorage.setItem(SALES_KEY, JSON.stringify(lines));
  }, []);

  const reloadFromApi = useCallback(async () => {
    const [nextParts, nextSales, nextMovements, nextReservations] = await Promise.all([
      api<InventoryPart[]>('/inventory'),
      api<InventorySaleLine[]>('/inventory/sale-lines'),
      api<InventoryMovement[]>('/inventory/movements'),
      api<InventoryReservation[]>('/inventory/reservations'),
    ]);
    setParts(nextParts);
    setSaleLines(nextSales.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)));
    setMovements(nextMovements);
    setReservations(nextReservations);
  }, []);

  useEffect(() => {
    if (apiMode) {
      if (authLoading) return;
      if (!isAuthenticated) {
        setParts([]);
        setSaleLines([]);
        setMovements([]);
        setReservations([]);
        return;
      }
      let cancelled = false;
      reloadFromApi().catch(() => {
        if (!cancelled) {
          toast({
            variant: 'destructive',
            title: 'Lageret kunne ikke hentes',
            description: 'Prøv igen om et øjeblik.',
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    let cancelled = false;
    const load = async () => {
      try {
        const count = await invDb.getPartsCount();
        if (count > 0) {
          setUseIndexedDb(true);
          const all = await invDb.getAllParts();
          let sales = await invDb.getAllSaleLines();
          const fromLs = localStorage.getItem(SALES_KEY);
          if (sales.length === 0 && fromLs) {
            try {
              const parsed = JSON.parse(fromLs) as InventorySaleLine[];
              if (parsed.length > 0) {
                for (const line of parsed) {
                  await invDb.appendSaleLine(line);
                }
                localStorage.removeItem(SALES_KEY);
                sales = parsed;
              }
            } catch {
              /* ignore */
            }
          }
          if (!cancelled) {
            setParts(all);
            setSaleLines(sales.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)));
          }
          return;
        }
      } catch {
        // IndexedDB not available
      }
      const stored = localStorage.getItem(STORAGE_KEY);
      const salesRaw = localStorage.getItem(SALES_KEY);
      if (stored) {
        try {
          const parsed = JSON.parse(stored) as InventoryPart[];
          if (!cancelled) setParts(parsed);
        } catch {
          if (!cancelled) setParts([]);
        }
      }
      if (salesRaw) {
        try {
          const parsed = JSON.parse(salesRaw) as InventorySaleLine[];
          if (!cancelled) setSaleLines(parsed.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)));
        } catch {
          if (!cancelled) setSaleLines([]);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [apiMode, authLoading, isAuthenticated, reloadFromApi]);

  const persistPart = useCallback(async (part: InventoryPart) => {
    if (useIndexedDb) {
      await invDb.putPart(part);
    } else {
      setParts(prev => {
        const next = prev.some(p => p.id === part.id)
          ? prev.map(p => p.id === part.id ? part : p)
          : [part, ...prev];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        return next;
      });
    }
  }, [useIndexedDb]);

  const addPart = useCallback(async (part: Omit<InventoryPart, 'id'>) => {
    if (apiMode) {
      const created = await api<InventoryPart>('/inventory', 'POST', part);
      await reloadFromApi();
      return created;
    }
    const newPart: InventoryPart = {
      ...part,
      id: `inv-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    };
    setParts(prev => {
      const next = [newPart, ...prev];
      if (!useIndexedDb) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
    if (useIndexedDb) invDb.putPart(newPart);
    return newPart;
  }, [apiMode, reloadFromApi, useIndexedDb]);

  const updatePart = useCallback(async (id: string, updates: Partial<InventoryPart>) => {
    if (apiMode) {
      await api<InventoryPart>(`/inventory/${id}`, 'PATCH', updates);
      await reloadFromApi();
      return;
    }
    setParts(prev => {
      const next = prev.map(p => p.id === id ? { ...p, ...updates } : p);
      if (!useIndexedDb) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      if (useIndexedDb) {
        const updated = next.find(p => p.id === id);
        if (updated) invDb.putPart(updated);
      }
      return next;
    });
  }, [apiMode, reloadFromApi, useIndexedDb]);

  const deletePart = useCallback(async (id: string) => {
    if (apiMode) {
      await api(`/inventory/${id}`, 'DELETE');
      await reloadFromApi();
      return;
    }
    setParts(prev => {
      const next = prev.filter(p => p.id !== id);
      if (!useIndexedDb) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      if (useIndexedDb) invDb.deletePart(id);
      return next;
    });
  }, [apiMode, reloadFromApi, useIndexedDb]);

  const getPartById = useCallback((id: string) => {
    return parts.find(p => p.id === id);
  }, [parts]);

  const getPartsByMachine = useCallback((machineId: string) => {
    return parts.filter(p => p.machineIds?.includes(machineId));
  }, [parts]);

  const getLowStockParts = useCallback(() => {
    return parts.filter(p => p.quantity <= p.minQuantity);
  }, [parts]);

  const recordSaleLine = useCallback(
    async (part: InventoryPart, amount: number, sale: InventorySaleMeta) => {
      if (amount <= 0) return;
      const line: InventorySaleLine = {
        id: `sale-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        occurredAt: new Date().toISOString(),
        inventoryPartId: part.id,
        partName: sale.partName,
        partNumber: sale.partNumber,
        quantity: amount,
        unitSalePrice: sale.unitSalePrice,
        lineTotal: sale.lineTotal,
        locationSnapshot: part.location,
        source: sale.source || 'offer',
        offerId: sale.offerId,
      };
      if (useIndexedDb) {
        await invDb.appendSaleLine(line);
        setSaleLines(prev => [line, ...prev].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)));
      } else {
        setSaleLines(prev => {
          const next = [line, ...prev].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
          persistSalesLs(next);
          return next;
        });
      }
    },
    [useIndexedDb, persistSalesLs]
  );

  const importBatch = useCallback(async (newParts: InventoryPart[]) => {
    if (apiMode) {
      await api<InventoryPart[]>('/inventory/import', 'POST', {
        parts: newParts.map(({ id: _id, ...rest }) => rest),
      });
      await reloadFromApi();
      return;
    }
    // Once IndexedDB has parts it becomes the source, so carry existing local parts over.
    if ((await invDb.getPartsCount()) === 0) {
      try {
        const existing = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as InventoryPart[];
        if (existing.length > 0) await invDb.putPartsBatch(existing);
      } catch {
        /* ignore unreadable local data */
      }
    }
    await invDb.putPartsBatch(newParts);
    setUseIndexedDb(true);
    const fromLs = localStorage.getItem(SALES_KEY);
    if (fromLs) {
      try {
        const parsed = JSON.parse(fromLs) as InventorySaleLine[];
        for (const line of parsed) {
          await invDb.appendSaleLine(line);
        }
        localStorage.removeItem(SALES_KEY);
        const merged = await invDb.getAllSaleLines();
        setSaleLines(merged.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)));
      } catch {
        /* ignore */
      }
    }
    if (newParts.length <= 1000) {
      setParts(prev => {
        const byId = new Map(prev.map(p => [p.id, p]));
        newParts.forEach(p => byId.set(p.id, p));
        return Array.from(byId.values());
      });
    } else {
      const recent = await invDb.getAllParts(500);
      setParts(recent);
    }
  }, [apiMode, reloadFromApi]);

  const refreshFromDb = useCallback(async () => {
    if (apiMode) {
      await reloadFromApi();
      return;
    }
    const all = await invDb.getAllParts(5000);
    if (all.length === 0 && !useIndexedDb) return;
    setParts(all);
    const sales = await invDb.getAllSaleLines();
    setSaleLines(sales.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)));
    if (all.length > 0) setUseIndexedDb(true);
  }, [apiMode, reloadFromApi, useIndexedDb]);

  const searchPartsInDb = useCallback(async (query: string) => {
    if (apiMode) {
      const results = await api<InventoryPart[]>(`/inventory?q=${encodeURIComponent(query)}`);
      setParts(results);
      return;
    }
    const results = await invDb.searchParts(query, 200);
    setParts(results);
  }, [apiMode]);

  const decreaseQuantity = useCallback(
    async (inventoryPartId: string, amount: number, sale?: InventorySaleMeta) => {
      if (amount <= 0) return;
      if (apiMode) {
        const consumed = await api<{ saleLine?: { id: string } | null }>(`/inventory/${inventoryPartId}/consume`, 'POST', { quantity: amount, sale });
        await reloadFromApi();
        return consumed.saleLine?.id;
      }
      if (useIndexedDb) {
        const part = await invDb.getPartById(inventoryPartId);
        if (!part) return;
        const newQty = Math.max(0, part.quantity - amount);
        const updated = { ...part, quantity: newQty };
        await invDb.putPart(updated);
        setParts(prev => prev.map(p => p.id === inventoryPartId ? updated : p));
        if (sale) await recordSaleLine(part, amount, sale);
      } else {
        const part = parts.find(p => p.id === inventoryPartId);
        if (!part) return;
        const newQty = Math.max(0, part.quantity - amount);
        updatePart(inventoryPartId, { quantity: newQty });
        if (sale) await recordSaleLine(part, amount, sale);
      }
    },
    [apiMode, reloadFromApi, useIndexedDb, parts, updatePart, recordSaleLine]
  );

  const consumeOfferParts = useCallback(
    async (
      offerId: string,
      lines: Array<InventorySaleMeta & { inventoryPartId: string; quantity: number }>
    ) => {
      if (!lines.length) return;
      if (apiMode) {
        await api('/inventory/consume-offer', 'POST', {
          offerId,
          parts: lines.map((line) => ({
            inventoryPartId: line.inventoryPartId,
            quantity: line.quantity,
            unitSalePrice: line.unitSalePrice,
            lineTotal: line.lineTotal,
            partName: line.partName,
            partNumber: line.partNumber,
          })),
        });
        await reloadFromApi();
        return;
      }
      const needed = new Map<string, number>();
      for (const line of lines) {
        needed.set(line.inventoryPartId, (needed.get(line.inventoryPartId) || 0) + line.quantity);
      }
      for (const [partId, quantity] of needed) {
        const part = useIndexedDb
          ? await invDb.getPartById(partId)
          : parts.find((row) => row.id === partId);
        if (!part || part.quantity < quantity) {
          throw new Error('Insufficient stock');
        }
      }
      for (const line of lines) {
        await decreaseQuantity(line.inventoryPartId, line.quantity, line);
      }
    },
    [apiMode, reloadFromApi, useIndexedDb, parts, decreaseQuantity]
  );

  /** Positiv delta trækker fra lager; negativ delta lægger tilbage. */
  const changeQuantity = useCallback(
    async (inventoryPartId: string, delta: number) => {
      if (delta === 0) return;
      if (apiMode) {
        await api(`/inventory/${inventoryPartId}/change`, 'POST', { delta });
        await reloadFromApi();
        return;
      }
      if (delta > 0) {
        await decreaseQuantity(inventoryPartId, delta);
        return;
      }
      const amount = Math.abs(delta);
      if (useIndexedDb) {
        const part = await invDb.getPartById(inventoryPartId);
        if (!part) return;
        const updated = { ...part, quantity: part.quantity + amount };
        await invDb.putPart(updated);
        setParts(prev => prev.map(p => p.id === inventoryPartId ? updated : p));
      } else {
        const part = parts.find(p => p.id === inventoryPartId);
        if (!part) return;
        updatePart(inventoryPartId, { quantity: part.quantity + amount });
      }
    },
    [apiMode, reloadFromApi, useIndexedDb, parts, updatePart, decreaseQuantity]
  );

  const reservePart = useCallback(async (inventoryPartId: string, quantity: number) => {
    if (!apiMode) return;
    await api(`/inventory/${inventoryPartId}/reservations`, 'POST', { quantity });
    await reloadFromApi();
  }, [apiMode, reloadFromApi]);

  const releaseReservation = useCallback(async (reservationId: string) => {
    if (!apiMode) return;
    await api(`/inventory/reservations/${reservationId}/release`, 'POST', {});
    await reloadFromApi();
  }, [apiMode, reloadFromApi]);

  return {
    parts,
    saleLines,
    movements,
    reservations,
    setParts,
    addPart,
    updatePart,
    deletePart,
    getPartById,
    getPartsByMachine,
    getLowStockParts,
    importBatch,
    refreshFromDb,
    searchPartsInDb,
    decreaseQuantity,
    consumeOfferParts,
    changeQuantity,
    reservePart,
    releaseReservation,
    useIndexedDb,
    persistPart,
  };
};
