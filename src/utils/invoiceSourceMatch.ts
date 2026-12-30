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
  } | null;
};

export type InvoiceSourceHint = {
  type?: string | null;
  description?: string | null;
  quantity?: number | null;
  billableItemId?: string | null;
  timeEntryId?: string | null;
  partId?: string | null;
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

const offerRows = (rows: UninvoicedMatchRow[], offerId: string) =>
  rows.filter((row) => row.source?.offerId === offerId);

const offerLineMatches = (row: UninvoicedMatchRow, item: InvoiceSourceHint) => {
  if (item.type && item.type !== 'part') return false;
  const description = String(item.description || '');
  const rowDescription = String(row.description || '');
  const sameName = Boolean(description) && (rowDescription === description || rowDescription.startsWith(`${description} (`));
  const sameQuantity = item.quantity == null || Number(row.quantity) === Number(item.quantity);
  return sameName && sameQuantity;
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
    const candidates = offerRows(rows, options.offerId);
    const used = new Set<string>();
    const matched: UninvoicedMatchRow[] = [];
    for (const item of items) {
      const row = candidates.find((candidate) => !used.has(candidate.id) && offerLineMatches(candidate, item));
      if (!row) return { matched: [], complete: false };
      used.add(row.id);
      matched.push(row);
    }
    return { matched, complete: matched.length === items.length };
  }

  const matched = matchUninvoicedSources(rows, items);
  const complete = items.every((item) => {
    if (item.partId) {
      return rows.some(
        (row) =>
          row.source?.timeEntryPartId === item.partId ||
          row.source?.sourceId === item.partId ||
          (Boolean(item.timeEntryId) &&
            row.source?.timeEntryId === item.timeEntryId &&
            Boolean(row.source?.stockMovementId || row.source?.timeEntryPartId))
      );
    }
    const keys = lineKeys(item);
    if (!keys.length) return false;
    return rows.some((row) => rowKeys(row).some((key) => keys.includes(key)));
  });
  return { matched: complete ? matched : [], complete };
};
