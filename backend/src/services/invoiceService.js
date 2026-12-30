const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { capabilitiesFor } = require("../utils/accessControl");
const {
  money,
  qty,
  timeAmount,
  materialAmount,
  isFinalizedStatus,
  isDraftStatus,
  billingStatusFromAllocations,
} = require("../utils/invoiceCalc");

const tenantWhere = (companyId, extra = {}) => ({
  companyId,
  deletedAt: null,
  ...extra,
});

const auditCtx = (req) => ({
  ipAddress: req?.ip,
  userAgent: req?.get?.("user-agent"),
});

const canReadInvoices = (auth) => Boolean(capabilitiesFor(auth).readInvoices);
const canManageInvoices = (auth) => Boolean(capabilitiesFor(auth).manageInvoices);
const canReadCost = (auth) => Boolean(capabilitiesFor(auth).readCostRates);

const requireRead = (auth) => {
  if (!canReadInvoices(auth)) throw new ApiError(403, "Insufficient permission");
};
const requireManage = (auth) => {
  if (!canManageInvoices(auth)) throw new ApiError(403, "Insufficient permission");
};

const LEGACY_OPEN_STATUSES = new Set(["draft", "pending_approval", "void"]);

const legacyInvoiceCovered = (entry) =>
  Boolean(
    entry &&
      (entry.invoiceTimeLines || []).some(
        (line) =>
          !line.deletedAt &&
          line.invoice &&
          !line.invoice.deletedAt &&
          !LEGACY_OPEN_STATUSES.has(line.invoice.status)
      )
  );

const timeSourceClosed = (entry) => Boolean(entry && (entry.billingStatus === "billed" || legacyInvoiceCovered(entry)));

const movementForSale = async (client, companyId, sale) => {
  if (!sale?.stockMovementId) return null;
  return client.stockMovement.findFirst({
    where: {
      id: sale.stockMovementId,
      companyId,
      inventoryPartId: sale.inventoryPartId,
      type: "consumption",
    },
  });
};

const moneyNumber = (value) => (value == null ? null : money(value));
const dateOnly = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
};

const INVOICE_INCLUDE = {
  customer: true,
  createdBy: { select: { id: true, fullName: true } },
  lines: {
    orderBy: { lineNumber: "asc" },
    include: {
      allocations: {
        include: {
          billableItem: {
            include: {
              timeEntry: { select: { id: true, description: true, userId: true, startTime: true, payrollStatus: true, billingStatus: true } },
              timeEntryPart: { select: { id: true, name: true, timeEntryId: true } },
              stockMovement: { select: { id: true, inventoryPartId: true, sourceType: true, sourceId: true, type: true } },
            },
          },
        },
      },
    },
  },
  creditNotes: { select: { id: true, invoiceNumber: true, status: true, kind: true } },
  creditsInvoice: { select: { id: true, invoiceNumber: true, status: true } },
};

const sortedIds = (ids) => [...new Set((ids || []).filter(Boolean))].sort();

const lockTimeEntries = async (tx, companyId, ids) => {
  for (const id of sortedIds(ids)) {
    await tx.$queryRaw`SELECT id FROM time_entries WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
  }
};

const lockTimeEntryParts = async (tx, companyId, ids) => {
  for (const id of sortedIds(ids)) {
    await tx.$queryRaw`SELECT id FROM time_entry_parts WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
  }
};

const lockSaleLines = async (tx, companyId, ids) => {
  for (const id of sortedIds(ids)) {
    await tx.$queryRaw`SELECT id FROM inventory_sale_lines WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
  }
};

const lockItems = async (tx, companyId, ids) => {
  for (const id of sortedIds(ids)) {
    await tx.$queryRaw`SELECT id FROM billable_items WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
  }
};

const nextInvoiceNumber = async (tx, companyId, scope, prefix) => {
  await tx.$executeRaw`
    INSERT INTO number_sequences (id, company_id, scope, prefix, next_value, padding, created_at, updated_at)
    VALUES (gen_random_uuid(), ${companyId}::uuid, ${scope}, ${prefix}, 1, 4, NOW(), NOW())
    ON CONFLICT (company_id, scope) DO NOTHING
  `;
  const rows = await tx.$queryRaw`
    SELECT id, prefix, next_value, padding
    FROM number_sequences
    WHERE company_id = ${companyId}::uuid AND scope = ${scope}
    FOR UPDATE
  `;
  const row = rows[0];
  let nextValue = Number(row.next_value);
  const padding = Number(row.padding) || 4;
  const sequencePrefix = row.prefix || prefix;
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const number = `${sequencePrefix}${String(nextValue).padStart(padding, "0")}`;
    nextValue += 1;
    const taken = await tx.invoice.findFirst({
      where: { companyId, invoiceNumber: number },
      select: { id: true },
    });
    if (!taken) {
      await tx.numberSequence.update({ where: { id: row.id }, data: { nextValue } });
      return number;
    }
  }
  throw new ApiError(409, "Could not allocate a unique invoice number");
};

const activeAllocations = (item) =>
  (item.allocations || []).filter((row) => !row.releasedAt);

const remainingQuantity = (item) => {
  const used = activeAllocations(item).reduce((sum, row) => sum + Number(row.quantity || 0), 0);
  return qty(Number(item.quantity) - used);
};

const serializeSource = (item) => {
  if (!item) return null;
  if (item.timeEntryId) {
    return { sourceType: "time", sourceId: item.timeEntryId, timeEntryId: item.timeEntryId };
  }
  if (item.stockMovementId) {
    const movement = item.stockMovement;
    return {
      sourceType: "material",
      sourceId: item.stockMovementId,
      stockMovementId: item.stockMovementId,
      inventoryPartId: movement?.inventoryPartId || null,
      movementSourceType: movement?.sourceType || null,
      movementSourceId: movement?.sourceId || null,
      timeEntryId: movement?.sourceType === "time_entry" ? movement.sourceId : null,
      saleLineId: item.saleLineId || null,
      offerId: movement?.sourceType === "offer" ? movement.sourceId : null,
    };
  }
  if (item.timeEntryPartId) {
    return {
      sourceType: "material",
      sourceId: item.timeEntryPartId,
      timeEntryPartId: item.timeEntryPartId,
      timeEntryId: item.timeEntryPart?.timeEntryId || null,
    };
  }
  return { sourceType: item.sourceType, sourceId: item.id };
};

const serializeItem = (item, auth, extras = {}) => {
  const remaining = remainingQuantity(item);
  const reserved = activeAllocations(item).some((row) => isDraftStatus(row.invoiceLine?.invoice?.status || extras.invoiceStatus));
  const result = {
    id: item.id,
    sourceType: item.sourceType,
    adjustmentId: item.adjustmentId || null,
    description: item.description,
    customerId: item.customerId,
    customerName: item.customer?.name || extras.customerName || null,
    workOrderId: item.workOrderId,
    machineId: item.machineId,
    taskId: item.taskId,
    quantity: qty(item.quantity),
    remainingQuantity: remaining,
    unit: item.unit,
    unitPrice: moneyNumber(item.unitPrice),
    amount: moneyNumber(item.amount),
    reservedInDraft: remaining <= 0,
    source: serializeSource(item),
    invoices: extras.invoices || [],
    approvedAt: item.approvedAt || null,
    sourceKind: "billable_item",
  };
  if (canReadCost(auth) && item.unitCost != null) result.unitCost = moneyNumber(item.unitCost);
  if (reserved) result.reservedInDraft = true;
  return result;
};

const serializeLine = (line, auth) => {
  const allocation = (line.allocations || []).find((row) => !row.releasedAt) || line.allocations?.[0] || null;
  const item = allocation?.billableItem || null;
  const snapshot = line.displaySnapshot && typeof line.displaySnapshot === "object" ? line.displaySnapshot : {};
  const result = {
    id: line.id,
    lineNumber: line.lineNumber,
    description: line.description,
    quantity: qty(line.quantity),
    unit: line.unit,
    unitPrice: moneyNumber(line.unitPrice),
    discountAmount: moneyNumber(line.discountAmount),
    taxRate: Number(line.taxRate || 0),
    lineTotal: moneyNumber(line.lineTotal),
    workOrderId: line.workOrderId,
    machineId: line.machineId,
    type: snapshot.type || (item?.sourceType === "time" ? "time" : "part"),
    timeEntryId: snapshot.timeEntryId || item?.timeEntryId || null,
    partId: snapshot.partId || item?.timeEntryPartId || item?.stockMovementId || null,
    source: serializeSource(item) || snapshot.source || null,
    billableItemId: item?.id || snapshot.billableItemId || null,
    creditsInvoiceLineId: line.creditsInvoiceLineId,
  };
  if (canReadCost(auth) && item?.unitCost != null) result.unitCost = moneyNumber(item.unitCost);
  return result;
};

const serializeInvoice = (invoice, auth) => {
  const snapshot = invoice.customerSnapshot && typeof invoice.customerSnapshot === "object" ? invoice.customerSnapshot : {};
  return {
    id: invoice.id,
    customerId: invoice.customerId,
    customerName: snapshot.name || invoice.customer?.name || "",
    invoiceNumber: invoice.invoiceNumber,
    kind: invoice.kind,
    status: invoice.status,
    creditsInvoiceId: invoice.creditsInvoiceId,
    creditsInvoiceNumber: invoice.creditsInvoice?.invoiceNumber || null,
    date: dateOnly(invoice.issueDate),
    dueDate: dateOnly(invoice.dueDate),
    currency: invoice.currency,
    subtotal: moneyNumber(invoice.subtotalAmount),
    vat: moneyNumber(invoice.taxAmount),
    total: moneyNumber(invoice.totalAmount),
    notes: invoice.notes,
    items: (invoice.lines || []).map((line) => serializeLine(line, auth)),
    createdAt: invoice.createdAt,
    finalizedAt: invoice.finalizedAt,
    reviewNote:
      invoice.status === "draft" || invoice.status === "pending_approval"
        ? "Kladden kan gennemgås. Moms, bogføring og endeligt nummer fastlægges ikke her; det eksterne regnskabssystem forbliver autoritativt. Nummer tildeles ved færdiggørelse."
        : null,
    creditNotes: invoice.creditNotes || [],
  };
};

const loadInvoice = async (companyId, id, client = prisma) => {
  const row = await client.invoice.findFirst({
    where: tenantWhere(companyId, { id }),
    include: INVOICE_INCLUDE,
  });
  if (!row) throw new ApiError(404, "Invoice not found");
  return row;
};

const findCustomerByName = async (tx, companyId, name) => {
  const trimmed = String(name || "").trim();
  if (!trimmed) return null;
  return tx.customer.findFirst({
    where: { companyId, deletedAt: null, name: trimmed },
  });
};

const ensureCustomer = async (tx, companyId, { customerId, customerName }, auth, req) => {
  if (customerId) {
    const customer = await tx.customer.findFirst({ where: { id: customerId, companyId, deletedAt: null } });
    if (!customer) throw new ApiError(404, "Customer not found");
    return customer;
  }
  if (customerName) {
    const existing = await findCustomerByName(tx, companyId, customerName);
    if (existing) return existing;
    const created = await tx.customer.create({
      data: { companyId, name: String(customerName).trim(), status: "active" },
    });
    await recordAuditLog({
      tx,
      companyId,
      actorUserId: auth?.userId || null,
      action: "create",
      entityType: "customer",
      entityId: created.id,
      details: { source: "invoice" },
      ...auditCtx(req),
    });
    return created;
  }
  return null;
};

const workOrderBillable = async (tx, companyId, workOrderId) => {
  if (!workOrderId) return true;
  const workOrder = await tx.workOrder.findFirst({
    where: { id: workOrderId, companyId, deletedAt: null },
    select: { billingMode: true, customerId: true, projectId: true, machineId: true },
  });
  if (!workOrder) return true;
  return workOrder.billingMode !== "non_billable";
};

const draftOnlyAllocations = async (tx, billableItemId) => {
  const allocations = await tx.billingAllocation.findMany({
    where: { billableItemId, releasedAt: null },
    include: { invoiceLine: { include: { invoice: { select: { id: true, status: true, kind: true } } } } },
  });
  if (!allocations.length) return { allocations, draftOnly: true };
  const draftOnly = allocations.every(
    (row) => isDraftStatus(row.invoiceLine?.invoice?.status) && row.invoiceLine?.invoice?.kind !== "credit_note"
  );
  return { allocations, draftOnly };
};

const refreshDraftLinesForItem = async (tx, item) => {
  const allocations = await tx.billingAllocation.findMany({
    where: { billableItemId: item.id, releasedAt: null },
    include: { invoiceLine: { include: { invoice: { select: { id: true, status: true, kind: true } } } } },
  });
  const invoiceIds = new Set();
  for (const allocation of allocations) {
    if (!isDraftStatus(allocation.invoiceLine?.invoice?.status) || allocation.invoiceLine?.invoice?.kind === "credit_note") {
      continue;
    }
    await tx.invoiceLine.update({
      where: { id: allocation.invoiceLineId },
      data: {
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.amount,
        description: item.description,
      },
    });
    await tx.billingAllocation.update({
      where: { id: allocation.id },
      data: { quantity: item.quantity, amount: item.amount },
    });
    invoiceIds.add(allocation.invoiceLine.invoice.id);
  }
  for (const invoiceId of invoiceIds) {
    const lines = await tx.invoiceLine.findMany({ where: { invoiceId } });
    const subtotal = money(lines.reduce((sum, line) => sum + Number(line.lineTotal || 0), 0));
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { subtotalAmount: subtotal, taxAmount: 0, totalAmount: subtotal },
    });
  }
};

const refreshUnallocatedItem = async (tx, existing, data) => {
  const allocationState = await draftOnlyAllocations(tx, existing.id);
  if (!allocationState.draftOnly) return existing;
  const changed =
    qty(existing.quantity) !== qty(data.quantity) ||
    money(existing.unitPrice) !== money(data.unitPrice) ||
    money(existing.amount) !== money(data.amount) ||
    String(existing.description || "") !== String(data.description || "") ||
    (existing.unitCost == null ? null : money(existing.unitCost)) !== (data.unitCost == null ? null : money(data.unitCost));
  if (!changed) return existing;
  const updated = await tx.billableItem.update({
    where: { id: existing.id },
    data: {
      quantity: data.quantity,
      unitPrice: data.unitPrice,
      unitCost: data.unitCost,
      amount: data.amount,
      description: data.description,
      customerId: data.customerId || existing.customerId,
    },
  });
  if (allocationState.allocations.length) await refreshDraftLinesForItem(tx, updated);
  return updated;
};

const voidUnallocatedTimeItem = async (tx, companyId, timeEntryId) => {
  const existing = await tx.billableItem.findFirst({
    where: { companyId, timeEntryId, voidedAt: null },
  });
  if (!existing) return null;
  const allocationState = await draftOnlyAllocations(tx, existing.id);
  if (allocationState.allocations.length) return null;
  return tx.billableItem.update({
    where: { id: existing.id },
    data: { voidedAt: new Date() },
  });
};

const billableChanged = (before, after) =>
  Boolean(before && after) &&
  (qty(before.quantity) !== qty(after.quantity) ||
    money(before.unitPrice) !== money(after.unitPrice) ||
    money(before.amount) !== money(after.amount) ||
    String(before.description || "") !== String(after.description || "") ||
    (before.unitCost == null ? null : money(before.unitCost)) !== (after.unitCost == null ? null : money(after.unitCost)) ||
    String(before.customerId || "") !== String(after.customerId || "") ||
    Boolean(before.voidedAt) !== Boolean(after.voidedAt));

const auditBillableWrite = async (tx, auth, req, before, after) => {
  if (!after) return after;
  if (!before) {
    await recordAuditLog({
      tx,
      companyId: after.companyId,
      actorUserId: auth?.userId || null,
      action: "create",
      entityType: "billable_item",
      entityId: after.id,
      details: { sourceType: after.sourceType },
      ...auditCtx(req),
    });
    return after;
  }
  if (after.voidedAt && !before.voidedAt) {
    await recordAuditLog({
      tx,
      companyId: after.companyId,
      actorUserId: auth?.userId || null,
      action: "update",
      entityType: "billable_item",
      entityId: after.id,
      details: { voided: true },
      ...auditCtx(req),
    });
    return after;
  }
  if (billableChanged(before, after)) {
    await recordAuditLog({
      tx,
      companyId: after.companyId,
      actorUserId: auth?.userId || null,
      action: "update",
      entityType: "billable_item",
      entityId: after.id,
      details: { sourceType: after.sourceType },
      ...auditCtx(req),
    });
  }
  return after;
};

const upsertBillableItem = async (tx, data) => {
  const where = { companyId: data.companyId, voidedAt: null };
  if (data.adjustmentId) where.adjustmentId = data.adjustmentId;
  else if (data.timeEntryId) {
    where.timeEntryId = data.timeEntryId;
    where.adjustmentId = null;
  } else if (data.stockMovementId) where.stockMovementId = data.stockMovementId;
  else if (data.timeEntryPartId) where.timeEntryPartId = data.timeEntryPartId;
  const existing = await tx.billableItem.findFirst({ where });
  if (existing) {
    const updated = await refreshUnallocatedItem(tx, existing, data);
    return { before: existing, item: updated };
  }
  try {
    const created = await tx.billableItem.create({ data });
    return { before: null, item: created };
  } catch (err) {
    if (err && err.code === "P2002") {
      const raced = await tx.billableItem.findFirst({ where });
      const updated = raced ? await refreshUnallocatedItem(tx, raced, data) : raced;
      return { before: raced, item: updated };
    }
    throw err;
  }
};

const remainingMovementLots = (movements) => {
  const lots = [];
  for (const movement of movements) {
    const delta = Number(movement.quantityDelta || 0);
    if (movement.type === "consumption" && delta < 0) {
      lots.push({ movement, remaining: qty(-delta) });
      continue;
    }
    if (movement.type === "return" && delta > 0) {
      let left = qty(delta);
      for (let index = lots.length - 1; index >= 0 && left > 0; index -= 1) {
        const take = Math.min(lots[index].remaining, left);
        lots[index].remaining = qty(lots[index].remaining - take);
        left = qty(left - take);
      }
    }
  }
  return lots.filter((lot) => lot.remaining > 0);
};

const sourceUnavailable = async (client, companyId, item) => {
  if (item.timeEntryId) {
    const entry = item.timeEntry?.id === item.timeEntryId
      ? item.timeEntry
      : await client.timeEntry.findFirst({ where: { id: item.timeEntryId, companyId } });
    if (!entry || entry.deletedAt) return true;
  }
  if (item.timeEntryPartId) {
    const part = item.timeEntryPart?.id === item.timeEntryPartId
      ? item.timeEntryPart
      : await client.timeEntryPart.findFirst({ where: { id: item.timeEntryPartId, companyId } });
    if (!part || part.deletedAt) return true;
    const entry = await client.timeEntry.findFirst({ where: { id: part.timeEntryId, companyId } });
    if (!entry || entry.deletedAt) return true;
  }
  const movement = item.stockMovement;
  if (movement?.sourceType === "time_entry" && movement.sourceId) {
    const entry = await client.timeEntry.findFirst({ where: { id: movement.sourceId, companyId } });
    if (!entry || entry.deletedAt) return true;
  }
  return false;
};

const resolveEntryCustomer = async (tx, entry) => {
  if (entry.customerId) return entry.customerId;
  if (entry.workOrderId) {
    const workOrder = await tx.workOrder.findFirst({
      where: { id: entry.workOrderId, companyId: entry.companyId, deletedAt: null },
      select: { customerId: true },
    });
    if (workOrder?.customerId) return workOrder.customerId;
  }
  if (entry.taskId) {
    const task = await tx.task.findFirst({
      where: { id: entry.taskId, companyId: entry.companyId, deletedAt: null },
      select: { workOrder: { select: { customerId: true } } },
    });
    if (task?.workOrder?.customerId) return task.workOrder.customerId;
  }
  return null;
};

const syncCompanyBillableItems = async (companyId, auth = null, req = null) => {
  return prisma.$transaction(async (client) => {
  const auditUpsert = async (data) => {
    const result = await upsertBillableItem(client, data);
    await auditBillableWrite(client, auth, req, result.before, result.item);
    return result.item;
  };
  const approved = await client.timeEntry.findMany({
    where: {
      companyId,
      deletedAt: null,
      approvalStatus: "approved",
      migrationHoldReason: null,
    },
    include: {
      parts: { where: { deletedAt: null } },
      workOrder: true,
      invoiceTimeLines: { where: { deletedAt: null }, include: { invoice: true } },
    },
  });

  for (const entry of approved) {
    const customerId = await resolveEntryCustomer(client, entry);
    if (!customerId) continue;
    if (!(await workOrderBillable(client, companyId, entry.workOrderId))) continue;

    if (!timeSourceClosed(entry) && Number(entry.billableMinutes || 0) > 0 && entry.hourlyRateCustomer != null) {
      await auditUpsert({
        companyId,
        sourceType: "time",
        timeEntryId: entry.id,
        customerId,
        workOrderId: entry.workOrderId,
        machineId: entry.machineId,
        taskId: entry.taskId,
        quantity: entry.billableMinutes,
        unit: "minute",
        unitPrice: money(entry.hourlyRateCustomer),
        unitCost: entry.hourlyRateInternal == null ? null : money(entry.hourlyRateInternal),
        amount: timeAmount(entry.billableMinutes, entry.hourlyRateCustomer),
        currency: "DKK",
        approvedAt: entry.approvedAt,
        description: entry.description || "Tidsregistrering",
      });
    } else if (!timeSourceClosed(entry)) {
      const voided = await voidUnallocatedTimeItem(client, companyId, entry.id);
      if (voided) await auditBillableWrite(client, auth, req, { ...voided, voidedAt: null }, voided);
    }

    const inventoryGroups = new Map();
    for (const part of entry.parts || []) {
      if (!part.inventoryPartId) {
        await auditUpsert({
          companyId,
          sourceType: "material",
          timeEntryPartId: part.id,
          stockMovementId: null,
          customerId,
          workOrderId: entry.workOrderId,
          machineId: entry.machineId,
          taskId: entry.taskId,
          quantity: qty(part.quantity),
          unit: "stk",
          unitPrice: money(part.unitPrice),
          unitCost: null,
          amount: materialAmount(part.quantity, part.unitPrice),
          currency: "DKK",
          approvedAt: entry.approvedAt,
          description: part.name,
        });
        continue;
      }
      const group = inventoryGroups.get(part.inventoryPartId) || [];
      group.push(part);
      inventoryGroups.set(part.inventoryPartId, group);
    }

    for (const [inventoryPartId, parts] of inventoryGroups) {
      const movements = await client.stockMovement.findMany({
        where: {
          companyId,
          inventoryPartId,
          sourceType: "time_entry",
          sourceId: entry.id,
          type: { in: ["consumption", "return"] },
        },
        orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
      });
      const lots = remainingMovementLots(movements);
      const groupQuantity = qty(parts.reduce((sum, part) => sum + Number(part.quantity || 0), 0));
      const groupAmount = money(parts.reduce((sum, part) => sum + materialAmount(part.quantity, part.unitPrice), 0));
      const unitPrice = groupQuantity ? money(groupAmount / groupQuantity) : money(parts[0].unitPrice);
      const description = parts.map((part) => part.name).filter(Boolean).join(", ") || parts[0].name;
      if (!lots.length) {
        for (const part of parts) {
          await auditUpsert({
            companyId,
            sourceType: "material",
            timeEntryPartId: part.id,
            stockMovementId: null,
            customerId,
            workOrderId: entry.workOrderId,
            machineId: entry.machineId,
            taskId: entry.taskId,
            quantity: qty(part.quantity),
            unit: "stk",
            unitPrice: money(part.unitPrice),
            unitCost: null,
            amount: materialAmount(part.quantity, part.unitPrice),
            currency: "DKK",
            approvedAt: entry.approvedAt,
            description: part.name,
          });
        }
        continue;
      }
      const liveMovementIds = new Set(lots.map((lot) => lot.movement.id));
      for (const lot of lots) {
        const quantity = qty(lot.remaining);
        await auditUpsert({
          companyId,
          sourceType: "material",
          timeEntryPartId: null,
          stockMovementId: lot.movement.id,
          customerId,
          workOrderId: entry.workOrderId,
          machineId: entry.machineId,
          taskId: entry.taskId,
          quantity,
          unit: "stk",
          unitPrice,
          unitCost: null,
          amount: materialAmount(quantity, unitPrice),
          currency: "DKK",
          approvedAt: entry.approvedAt,
          description,
        });
      }
      const stale = await client.billableItem.findMany({
        where: {
          companyId,
          voidedAt: null,
          stockMovement: {
            inventoryPartId,
            sourceType: "time_entry",
            sourceId: entry.id,
          },
        },
        include: { allocations: { where: { releasedAt: null } } },
      });
      for (const item of stale) {
        if (!liveMovementIds.has(item.stockMovementId) && item.allocations.length === 0) {
          const voided = await client.billableItem.update({ where: { id: item.id }, data: { voidedAt: new Date() } });
          await auditBillableWrite(client, auth, req, item, voided);
        }
      }
    }
  }

  const sales = await client.inventorySaleLine.findMany({
    where: { companyId },
    include: { inventoryPart: true },
  });
  for (const sale of sales) {
    const movement = await movementForSale(client, companyId, sale);
    if (!movement) continue;
    const existing = await client.billableItem.findFirst({
      where: { companyId, stockMovementId: movement.id, voidedAt: null },
    });
    if (existing) continue;
    // Direct sales without a stored customer are listed from the sale row.
    // The billable item is created when a draft names the customer.
  }
  }, { timeout: 20000 });
};

const attachSaleBillableItem = async (tx, { companyId, saleLine, movement, customerId }) => {
  if (!saleLine || !movement || !customerId) return null;
  if (qty(saleLine.quantity) !== qty(Math.abs(Number(movement.quantityDelta || 0)))) {
    throw new ApiError(409, "Sale quantity does not match the linked stock movement");
  }
  const result = await upsertBillableItem(tx, {
    companyId,
    sourceType: "material",
    stockMovementId: movement.id,
    customerId,
    quantity: qty(saleLine.quantity),
    unit: "stk",
    unitPrice: money(saleLine.unitSalePrice),
    unitCost: saleLine.inventoryPart?.purchasePrice == null ? null : money(saleLine.inventoryPart.purchasePrice),
    amount: money(saleLine.lineTotal),
    currency: "DKK",
    approvedAt: saleLine.occurredAt,
    description: `${saleLine.partName} (${saleLine.partNumber})`,
  });
  return result.item;
};

const refreshTimeEntryBillingStatus = async (tx, companyId, timeEntryId) => {
  if (!timeEntryId) return;
  const items = await tx.billableItem.findMany({
    where: { companyId, timeEntryId, voidedAt: null },
    include: {
      allocations: {
        where: { releasedAt: null },
        include: { invoiceLine: { include: { invoice: { select: { status: true } } } } },
      },
    },
  });
  if (!items.length) return;
  const allocations = items.flatMap((item) =>
    item.allocations.map((row) => ({
      quantity: row.quantity,
      releasedAt: row.releasedAt,
      invoiceStatus: row.invoiceLine?.invoice?.status,
    }))
  );
  const quantity = items.reduce((sum, item) => sum + Number(item.quantity), 0);
  const billingStatus = billingStatusFromAllocations(quantity, allocations);
  await tx.timeEntry.updateMany({
    where: { id: timeEntryId, companyId, deletedAt: null },
    data: { billingStatus },
  });
};

const invoicesForItem = async (companyId, itemId, client = prisma) => {
  const allocations = await client.billingAllocation.findMany({
    where: { companyId, billableItemId: itemId },
    include: {
      invoiceLine: {
        include: { invoice: { select: { id: true, invoiceNumber: true, status: true, kind: true } } },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return allocations.map((row) => ({
    invoiceId: row.invoiceLine.invoice.id,
    invoiceNumber: row.invoiceLine.invoice.invoiceNumber,
    status: row.invoiceLine.invoice.status,
    kind: row.invoiceLine.invoice.kind,
    invoiceLineId: row.invoiceLineId,
    releasedAt: row.releasedAt,
  }));
};

const listInvoices = async (auth, req) => {
  requireRead(auth);
  await syncCompanyBillableItems(auth.companyId, auth, req);
  const rows = await prisma.invoice.findMany({
    where: tenantWhere(auth.companyId),
    include: INVOICE_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => serializeInvoice(row, auth));
};

const getInvoice = async (auth, id, req) => {
  requireRead(auth);
  await syncCompanyBillableItems(auth.companyId, auth, req);
  return serializeInvoice(await loadInvoice(auth.companyId, id), auth);
};

const OPEN_ITEM_INCLUDE = {
  customer: true,
  timeEntry: { include: { invoiceTimeLines: { where: { deletedAt: null }, include: { invoice: true } } } },
  timeEntryPart: true,
  stockMovement: true,
  allocations: { include: { invoiceLine: { include: { invoice: true } } } },
};

const billableItemIsOpen = async (client, companyId, item) => {
  if (!item || item.voidedAt || item.writtenOffAt) return false;
  if (remainingQuantity(item) <= 0) return false;
  if (item.timeEntryId && !item.adjustmentId && timeSourceClosed(item.timeEntry) && activeAllocations(item).length === 0) return false;
  if (item.timeEntryId && !item.adjustmentId && Number(item.timeEntry?.billableMinutes || 0) <= 0) return false;
  if (await sourceUnavailable(client, companyId, item)) return false;
  return true;
};

const saleLineIsOpen = async (client, companyId, sale) => {
  if (!sale?.stockMovementId) return false;
  const movement = await movementForSale(client, companyId, sale);
  if (!movement) return false;
  if (qty(sale.quantity) !== qty(Math.abs(Number(movement.quantityDelta || 0)))) return false;
  const existing = await client.billableItem.findFirst({
    where: { companyId, stockMovementId: movement.id, voidedAt: null },
    include: { allocations: { where: { releasedAt: null } } },
  });
  if (existing) return false;
  return true;
};

const collectOpenCheckRows = async (tx, companyId, sourceId) => {
  const rows = { timeEntryIds: [], partIds: [], saleLineIds: [], billableItemIds: [] };
  const item = await tx.billableItem.findFirst({
    where: { id: sourceId, companyId },
    include: { timeEntryPart: true, stockMovement: true },
  });
  if (item) {
    rows.billableItemIds.push(item.id);
    if (item.timeEntryId) rows.timeEntryIds.push(item.timeEntryId);
    if (item.timeEntryPartId) {
      rows.partIds.push(item.timeEntryPartId);
      const part =
        item.timeEntryPart?.id === item.timeEntryPartId
          ? item.timeEntryPart
          : await tx.timeEntryPart.findFirst({ where: { id: item.timeEntryPartId, companyId } });
      if (part?.timeEntryId) rows.timeEntryIds.push(part.timeEntryId);
    }
    if (item.stockMovement?.sourceType === "time_entry" && item.stockMovement.sourceId) {
      rows.timeEntryIds.push(item.stockMovement.sourceId);
    }
  }
  const sale = await tx.inventorySaleLine.findFirst({
    where: { id: sourceId, companyId },
  });
  if (sale) {
    rows.saleLineIds.push(sale.id);
    const movement = await movementForSale(tx, companyId, sale);
    if (movement?.sourceType === "time_entry" && movement.sourceId) rows.timeEntryIds.push(movement.sourceId);
    if (sale.stockMovementId) {
      const linked = await tx.billableItem.findMany({
        where: { companyId, stockMovementId: sale.stockMovementId },
        select: { id: true },
      });
      for (const row of linked) rows.billableItemIds.push(row.id);
    }
  }
  return rows;
};

const lockTimeEntryClosure = async (tx, companyId, timeEntryId) => {
  await lockTimeEntries(tx, companyId, [timeEntryId]);
  const parts = await tx.timeEntryPart.findMany({
    where: { companyId, timeEntryId },
    select: { id: true },
  });
  const partIds = parts.map((part) => part.id);
  await lockTimeEntryParts(tx, companyId, partIds);
  const movements = await tx.stockMovement.findMany({
    where: { companyId, sourceType: "time_entry", sourceId: timeEntryId },
    select: { id: true },
  });
  const movementIds = movements.map((movement) => movement.id);
  const items = await tx.billableItem.findMany({
    where: {
      companyId,
      OR: [
        { timeEntryId },
        ...(partIds.length ? [{ timeEntryPartId: { in: partIds } }] : []),
        ...(movementIds.length ? [{ stockMovementId: { in: movementIds } }] : []),
      ],
    },
    select: { id: true },
  });
  await lockItems(
    tx,
    companyId,
    items.map((item) => item.id)
  );
};

const collectItemLockRows = async (tx, companyId, itemIds) => {
  const rows = { timeEntryIds: [], partIds: [], saleLineIds: [], billableItemIds: [...itemIds] };
  const items = itemIds.length
    ? await tx.billableItem.findMany({
        where: { companyId, id: { in: itemIds } },
        include: { timeEntryPart: true, stockMovement: true },
      })
    : [];
  for (const item of items) {
    if (item.timeEntryId) rows.timeEntryIds.push(item.timeEntryId);
    if (item.timeEntryPartId) {
      rows.partIds.push(item.timeEntryPartId);
      const part =
        item.timeEntryPart?.id === item.timeEntryPartId
          ? item.timeEntryPart
          : await tx.timeEntryPart.findFirst({ where: { id: item.timeEntryPartId, companyId } });
      if (part?.timeEntryId) rows.timeEntryIds.push(part.timeEntryId);
    }
    if (item.stockMovement?.sourceType === "time_entry" && item.stockMovement.sourceId) {
      rows.timeEntryIds.push(item.stockMovement.sourceId);
    }
    if (item.stockMovementId) {
      const sale = await tx.inventorySaleLine.findFirst({
        where: { companyId, stockMovementId: item.stockMovementId },
        select: { id: true },
      });
      if (sale) rows.saleLineIds.push(sale.id);
    }
  }
  return rows;
};

const lockFinalizeRows = async (tx, companyId, invoice) => {
  const itemIds = invoice.lines.flatMap((line) => line.allocations.map((row) => row.billableItemId));
  if (invoice.kind === "credit_note" && invoice.creditsInvoiceId) {
    const creditedLineIds = invoice.lines.map((line) => line.creditsInvoiceLineId).filter(Boolean);
    const originalLines = await tx.invoiceLine.findMany({
      where: { companyId, invoiceId: invoice.creditsInvoiceId, id: { in: creditedLineIds } },
      include: { allocations: true },
    });
    for (const line of originalLines) {
      for (const allocation of line.allocations) itemIds.push(allocation.billableItemId);
    }
  }
  const discovered = await collectItemLockRows(tx, companyId, itemIds);
  if (invoice.kind === "credit_note") {
    const extras = discovered.timeEntryIds.length
      ? await tx.billableItem.findMany({
          where: {
            companyId,
            timeEntryId: { in: sortedIds(discovered.timeEntryIds) },
            adjustmentId: { not: null },
            voidedAt: null,
          },
          select: { id: true },
        })
      : [];
    for (const extra of extras) discovered.billableItemIds.push(extra.id);
  }
  const withExtras = await collectItemLockRows(tx, companyId, discovered.billableItemIds);
  await lockTimeEntries(tx, companyId, [...discovered.timeEntryIds, ...withExtras.timeEntryIds]);
  await lockTimeEntryParts(tx, companyId, [...discovered.partIds, ...withExtras.partIds]);
  await lockSaleLines(tx, companyId, [...discovered.saleLineIds, ...withExtras.saleLineIds]);
  const itemIdsToLock = [...withExtras.billableItemIds];
  if (invoice.kind === "credit_note" && withExtras.timeEntryIds.length) {
    const extras = await tx.billableItem.findMany({
      where: {
        companyId,
        timeEntryId: { in: sortedIds(withExtras.timeEntryIds) },
        adjustmentId: { not: null },
        voidedAt: null,
      },
      select: { id: true },
    });
    for (const extra of extras) itemIdsToLock.push(extra.id);
  }
  await lockItems(tx, companyId, itemIdsToLock);
  return itemIdsToLock;
};

const lockOpenUninvoicedSource = async (tx, companyId, sourceId) => {
  const discovered = await collectOpenCheckRows(tx, companyId, sourceId);
  await lockTimeEntries(tx, companyId, discovered.timeEntryIds);
  await lockTimeEntryParts(tx, companyId, discovered.partIds);
  await lockSaleLines(tx, companyId, discovered.saleLineIds);
  const locked = await collectOpenCheckRows(tx, companyId, sourceId);
  await lockTimeEntries(tx, companyId, locked.timeEntryIds);
  await lockTimeEntryParts(tx, companyId, locked.partIds);
  await lockSaleLines(tx, companyId, locked.saleLineIds);
  await lockItems(tx, companyId, [...discovered.billableItemIds, ...locked.billableItemIds]);
  const item = await tx.billableItem.findFirst({
    where: { id: sourceId, companyId },
    include: OPEN_ITEM_INCLUDE,
  });
  if (item) {
    return (await billableItemIsOpen(tx, companyId, item)) ? { id: item.id, sourceKind: "billable_item" } : null;
  }
  const sale = await tx.inventorySaleLine.findFirst({
    where: { id: sourceId, companyId },
    include: { inventoryPart: true },
  });
  if (sale && (await saleLineIsOpen(tx, companyId, sale))) {
    return { id: sale.id, sourceKind: "sale_line" };
  }
  return null;
};

const listOpenUninvoicedSources = async (companyId, auth, req) => {
  await syncCompanyBillableItems(companyId, auth, req);
  const items = await prisma.billableItem.findMany({
    where: { companyId, voidedAt: null, writtenOffAt: null },
    include: {
      customer: true,
      timeEntry: { include: { invoiceTimeLines: { where: { deletedAt: null }, include: { invoice: true } } } },
      timeEntryPart: true,
      stockMovement: true,
      allocations: { include: { invoiceLine: { include: { invoice: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });
  const open = [];
  for (const item of items) {
    if (remainingQuantity(item) <= 0) continue;
    if (item.timeEntryId && !item.adjustmentId && timeSourceClosed(item.timeEntry) && activeAllocations(item).length === 0) continue;
    if (item.timeEntryId && !item.adjustmentId && Number(item.timeEntry?.billableMinutes || 0) <= 0) continue;
    if (await sourceUnavailable(prisma, companyId, item)) continue;
    const invoices = await invoicesForItem(companyId, item.id);
    open.push(serializeItem(item, auth, { invoices }));
  }

  const sales = await prisma.inventorySaleLine.findMany({
    where: { companyId, stockMovementId: { not: null } },
    include: { inventoryPart: true },
    orderBy: { occurredAt: "asc" },
  });
  for (const sale of sales) {
    const movement = await movementForSale(prisma, companyId, sale);
    if (!movement) continue;
    if (qty(sale.quantity) !== qty(Math.abs(Number(movement.quantityDelta || 0)))) continue;
    const existing = await prisma.billableItem.findFirst({
      where: { companyId, stockMovementId: movement.id, voidedAt: null },
      include: { allocations: { where: { releasedAt: null } } },
    });
    if (existing && remainingQuantity(existing) <= 0) continue;
    if (existing) continue;
    open.push({
      id: sale.id,
      sourceType: "material",
      description: `${sale.partName} (${sale.partNumber})`,
      customerId: null,
      customerName: null,
      quantity: qty(sale.quantity),
      remainingQuantity: qty(sale.quantity),
      unit: "stk",
      unitPrice: moneyNumber(sale.unitSalePrice),
      amount: moneyNumber(sale.lineTotal),
      reservedInDraft: false,
      saleLineId: sale.id,
      source: {
        sourceType: "sale",
        sourceId: sale.id,
        saleLineId: sale.id,
        stockMovementId: movement.id,
        offerId: sale.offerId || null,
        movementSourceType: movement.sourceType || null,
        movementSourceId: movement.sourceId || null,
      },
      invoices: [],
      approvedAt: sale.occurredAt || null,
      sourceKind: "sale_line",
    });
  }
  return open;
};

const listUninvoiced = async (auth, req) => {
  requireRead(auth);
  return listOpenUninvoicedSources(auth.companyId, auth, req);
};

const createDraft = async (auth, body, req) => {
  requireManage(auth);
  await syncCompanyBillableItems(auth.companyId, auth, req);
  if (!(body.billableItemIds || []).length && !(body.saleLineIds || []).length) {
    throw new ApiError(400, "At least one billable source is required");
  }

  const created = await prisma.$transaction(async (tx) => {
    let customer = await ensureCustomer(tx, auth.companyId, body, auth, req);
    const billableItemIds = [...(body.billableItemIds || [])];
    for (const saleLineId of sortedIds(body.saleLineIds || [])) {
      await lockSaleLines(tx, auth.companyId, [saleLineId]);
      const sale = await tx.inventorySaleLine.findFirst({
        where: { id: saleLineId, companyId: auth.companyId },
        include: { inventoryPart: true },
      });
      if (!sale) throw new ApiError(404, "Sale line not found");
      const movement = await movementForSale(tx, auth.companyId, sale);
      if (!movement) throw new ApiError(409, "Sale has no stock movement");
      if (!customer) throw new ApiError(400, "Customer is required");
      const item = await attachSaleBillableItem(tx, {
        companyId: auth.companyId,
        saleLine: sale,
        movement,
        customerId: customer.id,
      });
      if (!item) throw new ApiError(409, "Sale has no stock movement");
      billableItemIds.push(item.id);
    }
    await lockItems(tx, auth.companyId, billableItemIds);
    const items = await tx.billableItem.findMany({
      where: { companyId: auth.companyId, id: { in: billableItemIds }, voidedAt: null },
      include: {
        customer: true,
        allocations: { where: { releasedAt: null } },
        timeEntry: { include: { invoiceTimeLines: { where: { deletedAt: null }, include: { invoice: true } } } },
        timeEntryPart: true,
        stockMovement: true,
      },
    });
    if (items.length !== billableItemIds.length) throw new ApiError(404, "Billable source not found");

    for (const item of items) {
      if (remainingQuantity(item) <= 0) {
        throw new ApiError(409, "Source is already billed or reserved on a draft");
      }
      if (item.timeEntryId && !item.adjustmentId && timeSourceClosed(item.timeEntry) && activeAllocations(item).length === 0) {
        throw new ApiError(409, "Source is already billed or reserved on a draft");
      }
      if (item.timeEntryId && !item.adjustmentId && Number(item.timeEntry?.billableMinutes || 0) <= 0) {
        throw new ApiError(409, "Source is no longer available for invoicing");
      }
      if (item.timeEntryId && !item.adjustmentId && qty(item.quantity) !== qty(item.timeEntry.billableMinutes)) {
        throw new ApiError(409, "Billable minutes changed; review the source before drafting");
      }
      if (await sourceUnavailable(tx, auth.companyId, item)) {
        throw new ApiError(409, "Source is no longer available for invoicing");
      }
      if (!customer) {
        customer = item.customer;
      } else if (item.customerId !== customer.id) {
        throw new ApiError(409, "All invoice lines must belong to the same customer");
      }
    }
    if (!customer) throw new ApiError(400, "Customer is required");

    const issueDate = body.issueDate ? new Date(`${body.issueDate}T00:00:00.000Z`) : new Date();
    const due = body.dueDate
      ? new Date(`${body.dueDate}T00:00:00.000Z`)
      : new Date(issueDate.getTime() + 14 * 24 * 60 * 60 * 1000);

    const invoice = await tx.invoice.create({
      data: {
        companyId: auth.companyId,
        customerId: customer.id,
        createdByUserId: auth.userId,
        invoiceNumber: null,
        kind: "invoice",
        status: "draft",
        issueDate,
        dueDate: due,
        currency: "DKK",
        notes: body.notes || null,
        taxAmount: 0,
        customerSnapshot: {
          id: customer.id,
          name: customer.name,
          email: customer.email,
          addressLine1: customer.addressLine1,
          city: customer.city,
        },
      },
    });

    let lineNumber = 1;
    let subtotal = 0;
    for (const item of items) {
      const remaining = remainingQuantity(item);
      const amount = money(item.amount);
      const line = await tx.invoiceLine.create({
        data: {
          companyId: auth.companyId,
          invoiceId: invoice.id,
          lineNumber,
          workOrderId: item.workOrderId,
          projectId: item.projectId,
          machineId: item.machineId,
          description: item.description,
          quantity: remaining,
          unit: item.unit,
          unitPrice: item.unitPrice,
          discountAmount: item.discountAmount,
          taxRate: 0,
          lineTotal: amount,
          displaySnapshot: {
            type: item.sourceType === "time" ? "time" : "part",
            timeEntryId: item.timeEntryId,
            partId: item.timeEntryPartId || item.stockMovementId,
            billableItemId: item.id,
            source: serializeSource(item),
            unit: item.unit,
          },
        },
      });
      await tx.billingAllocation.create({
        data: {
          companyId: auth.companyId,
          billableItemId: item.id,
          invoiceLineId: line.id,
          quantity: remaining,
          amount,
          exclusive: !item.allowPartial,
        },
      });
      subtotal = money(subtotal + amount);
      lineNumber += 1;
    }

    await tx.invoice.update({
      where: { id: invoice.id },
      data: { subtotalAmount: subtotal, taxAmount: 0, totalAmount: subtotal },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "invoice",
      entityId: invoice.id,
      details: { status: "draft", lineCount: items.length },
      ...auditCtx(req),
    });

    return invoice.id;
  });

  return serializeInvoice(await loadInvoice(auth.companyId, created), auth);
};

const createDraftFromSale = async (auth, body, req) => {
  requireManage(auth);
  const sale = await prisma.inventorySaleLine.findFirst({
    where: { id: body.saleLineId, companyId: auth.companyId },
    include: { inventoryPart: true },
  });
  if (!sale) throw new ApiError(404, "Sale line not found");
  const movement = await movementForSale(prisma, auth.companyId, sale);
  if (!movement) throw new ApiError(409, "Sale has no stock movement");

  const item = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM inventory_sale_lines WHERE id = ${sale.id}::uuid AND company_id = ${auth.companyId}::uuid FOR UPDATE`;
    const customer = await ensureCustomer(tx, auth.companyId, body, auth, req);
    if (!customer) throw new ApiError(400, "Customer is required");
    const attached = await attachSaleBillableItem(tx, {
      companyId: auth.companyId,
      saleLine: sale,
      movement,
      customerId: customer.id,
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "billable_item",
      entityId: attached.id,
      details: { saleLineId: sale.id },
      ...auditCtx(req),
    });
    return attached;
  });
  return createDraft(
    auth,
    {
      billableItemIds: [item.id],
      customerId: item.customerId,
      notes: body.notes,
      dueDate: body.dueDate,
    },
    req
  );
};

const patchDraft = async (auth, id, body, req) => {
  requireManage(auth);
  const invoice = await loadInvoice(auth.companyId, id);
  if (!isDraftStatus(invoice.status)) throw new ApiError(409, "Finalized invoices are immutable");
  const data = {};
  if (body.notes !== undefined) data.notes = body.notes;
  if (body.dueDate !== undefined) data.dueDate = body.dueDate ? new Date(`${body.dueDate}T00:00:00.000Z`) : null;
  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({ where: { id }, data });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "invoice",
      entityId: id,
      details: { fields: Object.keys(data) },
      ...auditCtx(req),
    });
  });
  return serializeInvoice(await loadInvoice(auth.companyId, id), auth);
};

const removeDraftLine = async (auth, id, lineId, req) => {
  requireManage(auth);
  await prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({ where: tenantWhere(auth.companyId, { id }) });
    if (!invoice) throw new ApiError(404, "Invoice not found");
    if (!isDraftStatus(invoice.status)) throw new ApiError(409, "Finalized invoices are immutable");
    if (invoice.kind === "credit_note") throw new ApiError(409, "Credit note lines cannot be removed");
    const line = await tx.invoiceLine.findFirst({
      where: { id: lineId, invoiceId: id, companyId: auth.companyId },
      include: { allocations: true },
    });
    if (!line) throw new ApiError(404, "Invoice line not found");
    for (const allocation of line.allocations) {
      await tx.billingAllocation.delete({ where: { id: allocation.id } });
    }
    await tx.invoiceLine.delete({ where: { id: line.id } });
    const remaining = await tx.invoiceLine.findMany({ where: { invoiceId: id, companyId: auth.companyId } });
    const subtotal = remaining.reduce((sum, row) => money(sum + Number(row.lineTotal)), 0);
    await tx.invoice.update({
      where: { id },
      data: { subtotalAmount: subtotal, totalAmount: subtotal },
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "invoice",
      entityId: id,
      details: { removedLineId: lineId },
      ...auditCtx(req),
    });
  });
  return serializeInvoice(await loadInvoice(auth.companyId, id), auth);
};

const assertAdjustmentExtraWithinBilledBalance = async (tx, companyId, item) => {
  const latest = await tx.financialAdjustment.findFirst({
    where: {
      companyId,
      timeEntryId: item.timeEntryId,
      domain: { in: ["billing", "both"] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!latest) return;

  const original = await tx.billableItem.findFirst({
    where: { companyId, timeEntryId: item.timeEntryId, adjustmentId: null, voidedAt: null },
    include: {
      allocations: {
        where: { releasedAt: null },
        include: { invoiceLine: { include: { invoice: true } } },
      },
    },
  });
  const originalFinal = (original?.allocations || []).find((row) => {
    const invoice = row.invoiceLine?.invoice;
    return invoice && !invoice.deletedAt && invoice.kind === "invoice" && isFinalizedStatus(invoice.status);
  });
  if (!originalFinal) return;

  const extras = await tx.billableItem.findMany({
    where: { companyId, timeEntryId: item.timeEntryId, adjustmentId: { not: null }, voidedAt: null },
    include: {
      allocations: {
        where: { releasedAt: null },
        include: { invoiceLine: { include: { invoice: true } } },
      },
    },
  });
  let finalizedExtra = 0;
  for (const extra of extras) {
    if (extra.id === item.id) continue;
    const finalized = (extra.allocations || []).find((row) => {
      const invoice = row.invoiceLine?.invoice;
      return invoice && !invoice.deletedAt && invoice.kind === "invoice" && isFinalizedStatus(invoice.status);
    });
    if (finalized) finalizedExtra += Number(finalized.quantity || extra.quantity);
  }
  const billedAfter = Number(originalFinal.quantity || 0) + finalizedExtra + Number(item.quantity || 0);
  if (billedAfter > Number(latest.correctedMinutes)) {
    throw new ApiError(409, "Draft minutes exceed the corrected billed balance");
  }
};

const timeLineIsCurrent = (line, item) => {
  if (!item?.timeEntryId) return true;
  if (item.adjustmentId) {
    return qty(line.quantity) === qty(item.quantity) && money(line.lineTotal) === money(item.amount);
  }
  const minutes = Number(item.timeEntry?.billableMinutes || 0);
  if (minutes <= 0) return false;
  if (qty(line.quantity) !== qty(minutes)) return false;
  if (qty(item.quantity) !== qty(minutes)) return false;
  const rate = item.timeEntry?.hourlyRateCustomer ?? item.unitPrice;
  return money(line.lineTotal) === timeAmount(minutes, rate);
};

const finalizeInvoice = async (auth, id, req) => {
  requireManage(auth);
  await syncCompanyBillableItems(auth.companyId, auth, req);
  const finalizedId = await prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({
      where: tenantWhere(auth.companyId, { id }),
      include: {
        customer: true,
        lines: { include: { allocations: { include: { billableItem: true } } } },
      },
    });
    if (!invoice) throw new ApiError(404, "Invoice not found");
    if (!isDraftStatus(invoice.status)) throw new ApiError(409, "Invoice is already finalized");
    if (!invoice.lines.length) throw new ApiError(409, "An invoice needs at least one line");

    await lockFinalizeRows(tx, auth.companyId, invoice);
    if (invoice.kind !== "credit_note") {
      for (const line of invoice.lines) {
        for (const allocation of line.allocations) {
          const item = await tx.billableItem.findFirst({
            where: { id: allocation.billableItemId, companyId: auth.companyId },
            include: { timeEntry: true, timeEntryPart: true, stockMovement: true },
          });
          if (!item || item.voidedAt || (await sourceUnavailable(tx, auth.companyId, item))) {
            throw new ApiError(409, "Source is no longer available for invoicing");
          }
          if (!timeLineIsCurrent(line, item)) {
            throw new ApiError(409, "Billable minutes changed; review the draft before finalizing");
          }
          if (item.adjustmentId) {
            await assertAdjustmentExtraWithinBilledBalance(tx, auth.companyId, item);
          }
        }
      }
    }

    const company = await tx.company.findFirst({ where: { id: auth.companyId } });
    const number =
      invoice.kind === "credit_note"
        ? await nextInvoiceNumber(tx, auth.companyId, "credit_note", "K-")
        : await nextInvoiceNumber(tx, auth.companyId, "invoice", "F-");

    await tx.invoice.update({
      where: { id },
      data: {
        status: "finalized",
        invoiceNumber: number,
        finalizedAt: new Date(),
        finalizedByUserId: auth.userId,
        customerSnapshot: invoice.customerSnapshot || {
          id: invoice.customer.id,
          name: invoice.customer.name,
        },
        sellerSnapshot: {
          name: company?.name || null,
          registrationNo: company?.registrationNo || null,
          contactEmail: company?.contactEmail || null,
        },
      },
    });

    if (invoice.kind === "credit_note" && invoice.creditsInvoiceId) {
      const creditedLineIds = invoice.lines.map((line) => line.creditsInvoiceLineId).filter(Boolean);
      const originalLines = await tx.invoiceLine.findMany({
        where: {
          companyId: auth.companyId,
          invoiceId: invoice.creditsInvoiceId,
          id: { in: creditedLineIds },
        },
        include: { allocations: true },
      });
      const timeEntryIds = new Set();
      for (const line of originalLines) {
        for (const allocation of line.allocations) {
          if (!allocation.releasedAt) {
            await tx.billingAllocation.update({
              where: { id: allocation.id },
              data: { releasedAt: new Date() },
            });
            const item = await tx.billableItem.findFirst({ where: { id: allocation.billableItemId } });
            if (item?.timeEntryId) timeEntryIds.add(item.timeEntryId);
          }
        }
      }
      for (const timeEntryId of timeEntryIds) {
        const extras = await tx.billableItem.findMany({
          where: { companyId: auth.companyId, timeEntryId, adjustmentId: { not: null }, voidedAt: null },
          include: { allocations: { where: { releasedAt: null } } },
        });
        for (const extra of extras) {
          if (extra.allocations.length === 0) {
            await tx.billableItem.update({ where: { id: extra.id }, data: { voidedAt: new Date() } });
          }
        }
        await refreshTimeEntryBillingStatus(tx, auth.companyId, timeEntryId);
      }
    } else {
      const timeEntryIds = new Set();
      for (const line of invoice.lines) {
        for (const allocation of line.allocations) {
          if (allocation.billableItem?.timeEntryId) timeEntryIds.add(allocation.billableItem.timeEntryId);
        }
      }
      for (const timeEntryId of timeEntryIds) {
        await refreshTimeEntryBillingStatus(tx, auth.companyId, timeEntryId);
      }
    }

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "invoice",
      entityId: id,
      details: { status: "finalized", invoiceNumber: number, kind: invoice.kind },
      ...auditCtx(req),
    });
    return id;
  }, { timeout: 20000 });
  return serializeInvoice(await loadInvoice(auth.companyId, finalizedId), auth);
};

const createCreditNote = async (auth, id, req) => {
  requireManage(auth);
  const createdId = await prisma.$transaction(async (tx) => {
    const original = await tx.invoice.findFirst({
      where: tenantWhere(auth.companyId, { id }),
      include: { lines: { orderBy: { lineNumber: "asc" } }, customer: true },
    });
    if (!original) throw new ApiError(404, "Invoice not found");
    if (!isFinalizedStatus(original.status) || original.kind !== "invoice") {
      throw new ApiError(409, "Credit notes can only be created from a finalized invoice");
    }
    const existing = await tx.invoice.findFirst({
      where: {
        companyId: auth.companyId,
        creditsInvoiceId: original.id,
        deletedAt: null,
        status: { not: "void" },
      },
    });
    if (existing) throw new ApiError(409, "A credit note already exists for this invoice");

    const credit = await tx.invoice.create({
      data: {
        companyId: auth.companyId,
        customerId: original.customerId,
        createdByUserId: auth.userId,
        invoiceNumber: null,
        kind: "credit_note",
        status: "draft",
        creditsInvoiceId: original.id,
        issueDate: new Date(),
        dueDate: original.dueDate,
        currency: original.currency,
        subtotalAmount: original.subtotalAmount,
        taxAmount: original.taxAmount,
        totalAmount: original.totalAmount,
        notes: original.notes,
        customerSnapshot: original.customerSnapshot,
      },
    });

    for (const line of original.lines) {
      await tx.invoiceLine.create({
        data: {
          companyId: auth.companyId,
          invoiceId: credit.id,
          lineNumber: line.lineNumber,
          workOrderId: line.workOrderId,
          projectId: line.projectId,
          machineId: line.machineId,
          creditsInvoiceLineId: line.id,
          description: line.description,
          quantity: line.quantity,
          unit: line.unit,
          unitPrice: line.unitPrice,
          discountAmount: line.discountAmount,
          taxRate: line.taxRate,
          lineTotal: line.lineTotal,
          displaySnapshot: line.displaySnapshot,
        },
      });
    }

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "invoice",
      entityId: credit.id,
      details: { kind: "credit_note", creditsInvoiceId: original.id },
      ...auditCtx(req),
    });
    return credit.id;
  });
  return serializeInvoice(await loadInvoice(auth.companyId, createdId), auth);
};

const getInvoiceTrace = async (auth, id) => {
  requireRead(auth);
  const invoice = await loadInvoice(auth.companyId, id);
  return {
    invoice: serializeInvoice(invoice, auth),
    sources: (invoice.lines || []).map((line) => serializeLine(line, auth).source).filter(Boolean),
  };
};

const getSourceInvoices = async (auth, sourceType, sourceId, req) => {
  requireRead(auth);
  await syncCompanyBillableItems(auth.companyId, auth, req);
  const where = { companyId: auth.companyId, voidedAt: null };
  if (sourceType === "time") {
    where.timeEntryId = sourceId;
    where.adjustmentId = null;
  } else if (sourceType === "time_entry_part") where.timeEntryPartId = sourceId;
  else where.stockMovementId = sourceId;

  let item = await prisma.billableItem.findFirst({
    where,
    include: {
      customer: true,
      timeEntry: true,
      timeEntryPart: true,
      stockMovement: true,
      allocations: { include: { invoiceLine: { include: { invoice: true } } } },
    },
  });

  if (!item && sourceType === "time") {
    const partItems = await prisma.billableItem.findMany({
      where: {
        companyId: auth.companyId,
        voidedAt: null,
        OR: [{ timeEntryId: sourceId }, { timeEntryPart: { timeEntryId: sourceId } }, { stockMovement: { sourceId } }],
      },
      include: {
        customer: true,
        allocations: { include: { invoiceLine: { include: { invoice: true } } } },
        timeEntry: true,
        timeEntryPart: true,
        stockMovement: true,
      },
    });
    const invoices = [];
    for (const row of partItems) {
      invoices.push(...(await invoicesForItem(auth.companyId, row.id)));
    }
    return { sourceType, sourceId, items: partItems.map((row) => serializeItem(row, auth)), invoices };
  }

  if (!item && (sourceType === "sale" || sourceType === "material")) {
    const sale = await prisma.inventorySaleLine.findFirst({ where: { id: sourceId, companyId: auth.companyId } });
    if (sale) {
      const movement = await movementForSale(prisma, auth.companyId, sale);
      if (movement) {
        item = await prisma.billableItem.findFirst({
          where: { companyId: auth.companyId, stockMovementId: movement.id, voidedAt: null },
          include: {
            customer: true,
            timeEntry: true,
            timeEntryPart: true,
            stockMovement: true,
            allocations: { include: { invoiceLine: { include: { invoice: true } } } },
          },
        });
      }
    }
  }

  if (!item) throw new ApiError(404, "Billable source not found");
  return {
    sourceType,
    sourceId,
    item: serializeItem(item, auth, { invoices: await invoicesForItem(auth.companyId, item.id) }),
    invoices: await invoicesForItem(auth.companyId, item.id),
  };
};

const invoiceLinksForTimeEntry = async (companyId, timeEntryId) => {
  const items = await prisma.billableItem.findMany({
    where: {
      companyId,
      voidedAt: null,
      OR: [{ timeEntryId }, { timeEntryPart: { timeEntryId } }, { stockMovement: { sourceType: "time_entry", sourceId: timeEntryId } }],
    },
    select: { id: true },
  });
  const links = [];
  for (const item of items) {
    links.push(...(await invoicesForItem(companyId, item.id)));
  }
  const seen = new Set();
  return links.filter((row) => {
    const key = `${row.invoiceId}:${row.releasedAt || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

module.exports = {
  listInvoices,
  getInvoice,
  listUninvoiced,
  listOpenUninvoicedSources,
  lockOpenUninvoicedSource,
  lockTimeEntryClosure,
  createDraft,
  createDraftFromSale,
  patchDraft,
  removeDraftLine,
  finalizeInvoice,
  createCreditNote,
  getInvoiceTrace,
  getSourceInvoices,
  syncCompanyBillableItems,
  invoiceLinksForTimeEntry,
  canReadInvoices,
};
