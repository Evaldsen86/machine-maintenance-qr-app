export type UninvoicedMatchRow = {
  id: string;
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
  billableItemId?: string | null;
  timeEntryId?: string | null;
  partId?: string | null;
  source?: { sourceId?: string | null } | null;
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
    row.source?.offerId,
    row.source?.movementSourceId,
  ].filter((value): value is string => Boolean(value));

export const matchUninvoicedSources = (
  rows: UninvoicedMatchRow[],
  items: InvoiceSourceHint[],
  extraIds: Array<string | null | undefined> = []
) => {
  const wanted = new Set(
    [
      ...extraIds,
      ...items.flatMap((item) => [item.billableItemId, item.timeEntryId, item.partId, item.source?.sourceId]),
    ].filter((value): value is string => Boolean(value))
  );
  if (!wanted.size) return [];
  return rows.filter((row) => rowKeys(row).some((key) => wanted.has(key)));
};
