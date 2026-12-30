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

const lockItems = async (tx, companyId, ids) => {
  const ordered = [...new Set(ids)].sort();
  for (const id of ordered) {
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
    return {
      sourceType: "material",
      sourceId: item.stockMovementId,
      stockMovementId: item.stockMovementId,
      inventoryPartId: item.stockMovement?.inventoryPartId || null,
      movementSourceType: item.stockMovement?.sourceType || null,
      movementSourceId: item.stockMovement?.sourceId || null,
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

const ensureCustomer = async (tx, companyId, { customerId, customerName }) => {
  if (customerId) {
    const customer = await tx.customer.findFirst({ where: { id: customerId, companyId, deletedAt: null } });
    if (!customer) throw new ApiError(404, "Customer not found");
    return customer;
  }
  if (customerName) {
    const existing = await findCustomerByName(tx, companyId, customerName);
    if (existing) return existing;
    return tx.customer.create({
      data: { companyId, name: String(customerName).trim(), status: "active" },
    });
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

const upsertBillableItem = async (tx, data) => {
  const where = { companyId: data.companyId, voidedAt: null };
  if (data.timeEntryId) where.timeEntryId = data.timeEntryId;
  else if (data.stockMovementId) where.stockMovementId = data.stockMovementId;
  else if (data.timeEntryPartId) where.timeEntryPartId = data.timeEntryPartId;
  const existing = await tx.billableItem.findFirst({ where });
  if (existing) return existing;
  try {
    return await tx.billableItem.create({ data });
  } catch (err) {
    if (err && err.code === "P2002") {
      return tx.billableItem.findFirst({ where });
    }
    throw err;
  }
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

const syncCompanyBillableItems = async (companyId, client = prisma) => {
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
      await upsertBillableItem(client, {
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
    }

    const inventoryGroups = new Map();
    for (const part of entry.parts || []) {
      if (!part.inventoryPartId) {
        await upsertBillableItem(client, {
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
      const movement = await client.stockMovement.findFirst({
        where: {
          companyId,
          inventoryPartId,
          sourceType: "time_entry",
          sourceId: entry.id,
          type: "consumption",
        },
        orderBy: { occurredAt: "desc" },
      });
      const quantity = qty(parts.reduce((sum, part) => sum + Number(part.quantity || 0), 0));
      const amount = money(parts.reduce((sum, part) => sum + materialAmount(part.quantity, part.unitPrice), 0));
      const unitPrice = quantity ? money(amount / quantity) : money(parts[0].unitPrice);
      const payload = {
        companyId,
        sourceType: "material",
        timeEntryPartId: movement ? null : parts[0].id,
        stockMovementId: movement ? movement.id : null,
        customerId,
        workOrderId: entry.workOrderId,
        machineId: entry.machineId,
        taskId: entry.taskId,
        quantity,
        unit: "stk",
        unitPrice,
        unitCost: null,
        amount,
        currency: "DKK",
        approvedAt: entry.approvedAt,
        description: parts.map((part) => part.name).filter(Boolean).join(", ") || parts[0].name,
      };
      if (!movement) {
        for (const part of parts) {
          await upsertBillableItem(client, {
            ...payload,
            timeEntryPartId: part.id,
            quantity: qty(part.quantity),
            unitPrice: money(part.unitPrice),
            amount: materialAmount(part.quantity, part.unitPrice),
            description: part.name,
          });
        }
        continue;
      }
      const existing = await client.billableItem.findFirst({
        where: { companyId, stockMovementId: movement.id, voidedAt: null },
        include: { allocations: { where: { releasedAt: null } } },
      });
      if (!existing) {
        await upsertBillableItem(client, payload);
        continue;
      }
      if (existing.allocations.length === 0 && (qty(existing.quantity) !== quantity || money(existing.amount) !== amount)) {
        await client.billableItem.update({
          where: { id: existing.id },
          data: { quantity, unitPrice, amount, description: payload.description },
        });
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
    // Direct sales without a stored customer stay uninvoiced until a draft names the customer.
    // The source row is created when a customer can be resolved from a later draft request.
  }
};

const attachSaleBillableItem = async (tx, { companyId, saleLine, movement, customerId }) => {
  if (!saleLine || !movement || !customerId) return null;
  return upsertBillableItem(tx, {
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

const listInvoices = async (auth) => {
  requireRead(auth);
  const rows = await prisma.invoice.findMany({
    where: tenantWhere(auth.companyId),
    include: INVOICE_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => serializeInvoice(row, auth));
};

const getInvoice = async (auth, id) => {
  requireRead(auth);
  return serializeInvoice(await loadInvoice(auth.companyId, id), auth);
};

const listUninvoiced = async (auth) => {
  requireRead(auth);
  await syncCompanyBillableItems(auth.companyId);
  const items = await prisma.billableItem.findMany({
    where: { companyId: auth.companyId, voidedAt: null, writtenOffAt: null },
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
    if (item.timeEntryId && timeSourceClosed(item.timeEntry) && activeAllocations(item).length === 0) continue;
    const invoices = await invoicesForItem(auth.companyId, item.id);
    open.push(serializeItem(item, auth, { invoices }));
  }
  return open;
};

const createDraft = async (auth, body, req) => {
  requireManage(auth);
  await syncCompanyBillableItems(auth.companyId);

  const created = await prisma.$transaction(async (tx) => {
    await lockItems(tx, auth.companyId, body.billableItemIds);
    const items = await tx.billableItem.findMany({
      where: { companyId: auth.companyId, id: { in: body.billableItemIds }, voidedAt: null },
      include: {
        customer: true,
        allocations: { where: { releasedAt: null } },
        timeEntry: { include: { invoiceTimeLines: { where: { deletedAt: null }, include: { invoice: true } } } },
        timeEntryPart: true,
        stockMovement: true,
      },
    });
    if (items.length !== body.billableItemIds.length) throw new ApiError(404, "Billable source not found");

    let customer = await ensureCustomer(tx, auth.companyId, body);
    for (const item of items) {
      if (remainingQuantity(item) <= 0) {
        throw new ApiError(409, "Source is already billed or reserved on a draft");
      }
      if (item.timeEntryId && timeSourceClosed(item.timeEntry) && activeAllocations(item).length === 0) {
        throw new ApiError(409, "Source is already billed or reserved on a draft");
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
    const customer = await ensureCustomer(tx, auth.companyId, body);
    if (!customer) throw new ApiError(400, "Customer is required");
    return attachSaleBillableItem(tx, {
      companyId: auth.companyId,
      saleLine: sale,
      movement,
      customerId: customer.id,
    });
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
  await prisma.invoice.update({ where: { id }, data });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "update",
    entityType: "invoice",
    entityId: id,
    details: { fields: Object.keys(data) },
    ...auditCtx(req),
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

const finalizeInvoice = async (auth, id, req) => {
  requireManage(auth);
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

    const itemIds = invoice.lines.flatMap((line) => line.allocations.map((row) => row.billableItemId));
    await lockItems(tx, auth.companyId, itemIds);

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
  });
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

const getSourceInvoices = async (auth, sourceType, sourceId) => {
  requireRead(auth);
  await syncCompanyBillableItems(auth.companyId);
  const where = { companyId: auth.companyId, voidedAt: null };
  if (sourceType === "time") where.timeEntryId = sourceId;
  else if (sourceType === "time_entry_part") where.timeEntryPartId = sourceId;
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
