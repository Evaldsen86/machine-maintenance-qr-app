const money = (value) => Math.round(Number(value || 0) * 100) / 100;
const qty = (value) => Math.round(Number(value || 0) * 1000) / 1000;

const timeAmount = (minutes, hourlyRate) => money((Number(minutes || 0) / 60) * Number(hourlyRate || 0));
const materialAmount = (quantity, unitPrice) => money(Number(quantity || 0) * Number(unitPrice || 0));

const FINALIZED_STATUSES = new Set(["finalized", "sent", "paid"]);
const DRAFT_STATUSES = new Set(["draft", "pending_approval"]);

const isFinalizedStatus = (status) => FINALIZED_STATUSES.has(status);
const isDraftStatus = (status) => DRAFT_STATUSES.has(status);

const billingStatusFromAllocations = (itemQuantity, allocations) => {
  const billedQty = (allocations || [])
    .filter((row) => !row.releasedAt && isFinalizedStatus(row.invoiceStatus))
    .reduce((sum, row) => sum + Number(row.quantity || 0), 0);
  if (billedQty <= 0) return "unbilled";
  if (billedQty + 0.0005 >= Number(itemQuantity || 0)) return "billed";
  return "partially_billed";
};

module.exports = {
  money,
  qty,
  timeAmount,
  materialAmount,
  isFinalizedStatus,
  isDraftStatus,
  billingStatusFromAllocations,
  FINALIZED_STATUSES,
};
