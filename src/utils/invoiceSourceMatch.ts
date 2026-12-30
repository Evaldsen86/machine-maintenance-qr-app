export type UninvoicedMatchRow = {
  id: string;
  quantity?: number;
  description?: string;
  saleLineId?: string | null;
  source?: {
    sourceId?: string | null;
    timeEntryId?: string | null;
    timeEntryPartId?: string | null;
    stockMovementId?: string | null;
    saleLineId?: string | null;
    offerId?: string | null;
    movementSourceId?: string | null;
    inventoryPartId?: string | null;
  } | null;
};

export type InvoiceSourceHint = {
  type?: string | null;
  description?: string | null;
  quantity?: number | null;
  billableItemId?: string | null;
  timeEntryId?: string | null;
  partId?: string | null;
  inventoryPartId?: string | null;
  source?: { sourceId?: string | null; saleLineId?: string | null; offerId?: string | null } | null;
};

const rowKeys = (row: UninvoicedMatchRow) =>
  [
    row.id,
    row.saleLineId,
    row.source?.sourceId,
    row.source?.timeEntryId,
    row.source?.timeEntryPartId,
    row.source?.stockMovementId,
    row.source?.saleLineId,
    row.source?.movementSourceId,
  ].filter((value): value is string => Boolean(value));

const lineKeys = (item: InvoiceSourceHint) =>
  [item.billableItemId, item.timeEntryId, item.partId, item.source?.sourceId, item.source?.saleLineId].filter(
    (value): value is string => Boolean(value)
  );

export const matchUninvoicedSources = (
  rows: UninvoicedMatchRow[],
  items: InvoiceSourceHint[],
  extraIds: Array<string | null | undefined> = []
) => {
  const wanted = new Set(
    [...extraIds, ...items.flatMap((item) => lineKeys(item))].filter((value): value is string => Boolean(value))
  );
  if (!wanted.size) return [];
  return rows.filter((row) => rowKeys(row).some((key) => wanted.has(key)));
};

const isSaleRow = (row: UninvoicedMatchRow) => Boolean(row.saleLineId || row.source?.saleLineId);

const isTimeRow = (row: UninvoicedMatchRow) =>
  Boolean(row.source?.timeEntryId) && !row.source?.stockMovementId && !row.source?.timeEntryPartId && !isSaleRow(row);

const isMaterialRow = (row: UninvoicedMatchRow) =>
  !isSaleRow(row) && Boolean(row.source?.stockMovementId || row.source?.timeEntryPartId);

const samePartName = (row: UninvoicedMatchRow, item: InvoiceSourceHint) => {
  const description = String(item.description || '');
  const rowDescription = String(row.description || '');
  return Boolean(description) && (rowDescription === description || rowDescription.startsWith(`${description} (`));
};

const partRowMatches = (row: UninvoicedMatchRow, item: InvoiceSourceHint) => {
  if (!isMaterialRow(row)) return false;
  if (item.partId && (row.source?.timeEntryPartId === item.partId || row.source?.sourceId === item.partId)) return true;
  if (!item.timeEntryId || row.source?.timeEntryId !== item.timeEntryId) return false;
  if (item.inventoryPartId && row.source?.inventoryPartId) return row.source.inventoryPartId === item.inventoryPartId;
  return samePartName(row, item);
};

const groupedPartKey = (item: InvoiceSourceHint) =>
  item.timeEntryId && item.inventoryPartId ? `${item.timeEntryId}:${item.inventoryPartId}` : null;

const isFallbackPartRow = (row: UninvoicedMatchRow) =>
  Boolean(row.source?.timeEntryPartId) && !row.source?.stockMovementId;

const offerSaleRows = (rows: UninvoicedMatchRow[], offerId: string) =>
  rows.filter((row) => isSaleRow(row) && row.source?.offerId === offerId);

const offerPartMatches = (row: UninvoicedMatchRow, item: InvoiceSourceHint) => {
  if (item.type !== 'part' || !isSaleRow(row)) return false;
  const sameQuantity = item.quantity == null || Number(row.quantity) === Number(item.quantity);
  return samePartName(row, item) && sameQuantity;
};

export const selectInvoiceSources = (
  rows: UninvoicedMatchRow[],
  items: InvoiceSourceHint[],
  options: { offerId?: string | null } = {}
) => {
  if (!items.length) {
    return { matched: [] as UninvoicedMatchRow[], complete: false };
  }

  if (options.offerId) {
    if (items.some((item) => item.type !== 'part')) {
      return { matched: [] as UninvoicedMatchRow[], complete: false };
    }
    const candidates = offerSaleRows(rows, options.offerId);
    const used = new Set<string>();
    const matched: UninvoicedMatchRow[] = [];
    for (const item of items) {
      const row = candidates.find((candidate) => !used.has(candidate.id) && offerPartMatches(candidate, item));
      if (!row) return { matched: [], complete: false };
      used.add(row.id);
      matched.push(row);
    }
    return { matched, complete: matched.length === items.length };
  }

  const used = new Set<string>();
  const matched: UninvoicedMatchRow[] = [];
  const groupedParts = new Set<string>();
  for (const item of items) {
    if (item.partId) {
      const ownFallback = rows.filter(
        (row) =>
          !used.has(row.id) &&
          isFallbackPartRow(row) &&
          (row.source?.timeEntryPartId === item.partId || row.source?.sourceId === item.partId)
      );
      if (ownFallback.length) {
        for (const row of ownFallback) {
          used.add(row.id);
          matched.push(row);
        }
        continue;
      }
      const groupKey = groupedPartKey(item);
      if (groupKey && groupedParts.has(groupKey)) continue;
      const fresh = rows.filter(
        (row) => partRowMatches(row, item) && !used.has(row.id) && Boolean(row.source?.stockMovementId)
      );
      if (!fresh.length) return { matched: [], complete: false };
      for (const row of fresh) {
        used.add(row.id);
        matched.push(row);
      }
      if (groupKey) groupedParts.add(groupKey);
      continue;
    }
    const keys = lineKeys(item);
    if (!keys.length) return { matched: [], complete: false };
    const row = rows.find((candidate) => {
      if (used.has(candidate.id)) return false;
      if (item.timeEntryId && !item.partId) return isTimeRow(candidate) && candidate.source?.timeEntryId === item.timeEntryId;
      return rowKeys(candidate).some((key) => keys.includes(key));
    });
    if (!row) return { matched: [], complete: false };
    used.add(row.id);
    matched.push(row);
  }
  return { matched, complete: matched.length > 0 && items.length > 0 };
};
