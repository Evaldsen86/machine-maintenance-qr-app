const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { capabilitiesFor } = require("../utils/accessControl");
const { parseDanishNumber } = require("../utils/danishNumber");

const tenantWhere = (companyId, extra = {}) => ({
  companyId,
  deletedAt: null,
  ...extra,
});

const auditCtx = (req) => ({
  ipAddress: req?.ip,
  userAgent: req?.get?.("user-agent"),
});

const qty = (value) => Math.round(Number(value || 0) * 1000) / 1000;
const money = (value) => (value == null || value === "" ? null : Math.round(Number(value) * 100) / 100);

const canReadInventory = (auth) => Boolean(capabilitiesFor(auth).readInventory);
const canManageInventory = (auth) => Boolean(capabilitiesFor(auth).manageInventory);
const canReadInventoryCost = (auth) => Boolean(capabilitiesFor(auth).readInventoryCost);
const canConsumeInventory = (auth) => Boolean(capabilitiesFor(auth).consumeInventory);

const requireRead = (auth) => {
  if (!canReadInventory(auth)) throw new ApiError(403, "Insufficient permission");
};
const requireManage = (auth) => {
  if (!canManageInventory(auth)) throw new ApiError(403, "Insufficient permission");
};
const requireConsume = (auth) => {
  if (!canConsumeInventory(auth)) throw new ApiError(403, "Insufficient permission");
};

const metadataOf = (row) => (row.metadata && typeof row.metadata === "object" ? row.metadata : {});

const serializePart = (row, auth) => {
  const meta = metadataOf(row);
  const quantity = qty(row.quantityInStock);
  const reserved = qty(row.quantityReserved);
  const serialized = {
    id: row.id,
    name: row.name,
    partNumber: row.partNumber || "",
    quantity,
    quantityReserved: reserved,
    availableQuantity: qty(quantity - reserved),
    minQuantity: qty(row.minimumStockLevel),
    unit: row.unit || "stk",
    unitPrice: money(row.unitPrice) ?? 0,
    category: row.category || undefined,
    location: row.locationName || undefined,
    machineIds: Array.isArray(meta.machineIds) ? meta.machineIds : [],
    notes: meta.notes || undefined,
  };
  if (canReadInventoryCost(auth)) {
    serialized.purchasePrice = row.purchasePrice == null ? undefined : money(row.purchasePrice);
    serialized.marginPercent = row.marginPercent == null ? undefined : money(row.marginPercent);
  }
  return serialized;
};

const serializeMovement = (row, auth) => {
  const serialized = {
    id: row.id,
    inventoryPartId: row.inventoryPartId,
    type: row.type,
    quantityDelta: qty(row.quantityDelta),
    quantityAfter: qty(row.quantityAfter),
    sourceType: row.sourceType || undefined,
    sourceId: row.sourceId || undefined,
    note: row.note || undefined,
    occurredAt: row.occurredAt.toISOString(),
    actorUserId: row.actorUserId || undefined,
  };
  if (canReadInventoryCost(auth) && row.unitCost != null) {
    serialized.unitCost = money(row.unitCost);
  }
  return serialized;
};

const serializeReservation = (row) => ({
  id: row.id,
  inventoryPartId: row.inventoryPartId,
  quantity: qty(row.quantity),
  status: row.status,
  note: row.note || undefined,
  createdAt: row.createdAt.toISOString(),
  releasedAt: row.releasedAt ? row.releasedAt.toISOString() : null,
});

const serializeSaleLine = (row) => ({
  id: row.id,
  occurredAt: row.occurredAt.toISOString(),
  inventoryPartId: row.inventoryPartId,
  partName: row.partName,
  partNumber: row.partNumber,
  quantity: qty(row.quantity),
  unitSalePrice: money(row.unitSalePrice) ?? 0,
  lineTotal: money(row.lineTotal) ?? 0,
  locationSnapshot: row.locationSnapshot || undefined,
  source: row.source === "offer" ? "offer" : "direct",
  offerId: row.offerId || undefined,
});

const lockPart = async (tx, companyId, id) => {
  const rows = await tx.$queryRaw`
    SELECT id
    FROM inventory_parts
    WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid AND deleted_at IS NULL
    FOR UPDATE
  `;
  if (!rows.length) throw new ApiError(404, "Inventory part not found");
};

const loadPart = async (companyId, id, client = prisma) => {
  const part = await client.inventoryPart.findFirst({ where: tenantWhere(companyId, { id }) });
  if (!part) throw new ApiError(404, "Inventory part not found");
  return part;
};

const writeMovement = async (tx, { companyId, part, type, delta, actorUserId, sourceType, sourceId, note, unitCost }) => {
  const nextQty = qty(Number(part.quantityInStock) + delta);
  if (nextQty < 0) throw new ApiError(409, "Insufficient stock");
  if (qty(part.quantityReserved) > nextQty) throw new ApiError(409, "Insufficient available stock");
  const updated = await tx.inventoryPart.update({
    where: { id: part.id },
    data: {
      quantityInStock: nextQty,
      status: nextQty <= 0 ? "out_of_stock" : nextQty <= Number(part.minimumStockLevel) ? "low_stock" : "active",
    },
  });
  const movement = await tx.stockMovement.create({
    data: {
      companyId,
      inventoryPartId: part.id,
      type,
      quantityDelta: delta,
      quantityAfter: nextQty,
      unitCost: unitCost == null ? part.purchasePrice : unitCost,
      sourceType: sourceType || null,
      sourceId: sourceId || null,
      note: note || null,
      actorUserId: actorUserId || null,
    },
  });
  return { part: updated, movement };
};

const applyQuantityChange = async (tx, { companyId, partId, delta, type, actorUserId, sourceType, sourceId, note, unitCost }) => {
  if (qty(delta) === 0) {
    return loadPart(companyId, partId, tx);
  }
  await lockPart(tx, companyId, partId);
  const part = await loadPart(companyId, partId, tx);
  const written = await writeMovement(tx, {
    companyId,
    part,
    type,
    delta: qty(delta),
    actorUserId,
    sourceType,
    sourceId,
    note,
    unitCost,
  });
  return written.part;
};

const listParts = async (auth, query = {}) => {
  requireRead(auth);
  const where = tenantWhere(auth.companyId);
  if (query.q) {
    const q = String(query.q).trim();
    where.OR = [
      { name: { contains: q, mode: "insensitive" } },
      { partNumber: { contains: q, mode: "insensitive" } },
      { locationName: { contains: q, mode: "insensitive" } },
      { category: { contains: q, mode: "insensitive" } },
    ];
  }
  const rows = await prisma.inventoryPart.findMany({
    where,
    orderBy: [{ category: "asc" }, { locationName: "asc" }, { name: "asc" }],
    take: 5000,
  });
  return rows.map((row) => serializePart(row, auth));
};

const getPart = async (auth, id) => {
  requireRead(auth);
  return serializePart(await loadPart(auth.companyId, id), auth);
};

const createPartRecord = async (tx, auth, body, req, sourceType = "manual") => {
  const quantity = qty(parseDanishNumber(body.quantity) ?? 0);
  if (quantity < 0) throw new ApiError(400, "Quantity cannot be negative");
  const minQuantity = qty(parseDanishNumber(body.minQuantity) ?? 0);
  const purchasePrice = canReadInventoryCost(auth) ? money(parseDanishNumber(body.purchasePrice)) : null;
  const unitPrice = money(parseDanishNumber(body.unitPrice) ?? 0) ?? 0;
  const marginPercent = canReadInventoryCost(auth) ? money(parseDanishNumber(body.marginPercent)) : null;
  const created = await tx.inventoryPart.create({
    data: {
      companyId: auth.companyId,
      name: String(body.name || "").trim(),
      partNumber: String(body.partNumber || "").trim() || null,
      sku: body.sku || null,
      unit: body.unit || "stk",
      quantityInStock: 0,
      quantityReserved: 0,
      minimumStockLevel: minQuantity,
      locationName: body.location || null,
      category: body.category || null,
      purchasePrice,
      unitPrice,
      marginPercent,
      metadata: {
        machineIds: Array.isArray(body.machineIds) ? body.machineIds : [],
        notes: body.notes || undefined,
      },
    },
  });
  let part = created;
  if (quantity !== 0) {
    part = (await writeMovement(tx, {
      companyId: auth.companyId,
      part: created,
      type: "receipt",
      delta: quantity,
      actorUserId: auth.userId,
      sourceType,
      sourceId: created.id,
      unitCost: purchasePrice,
    })).part;
  }
  await recordAuditLog({
    tx,
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "create",
    entityType: "inventory_part",
    entityId: created.id,
    details: { partNumber: created.partNumber, quantity },
    ...auditCtx(req),
  });
  return part;
};

const createPart = async (auth, body, req) => {
  requireManage(auth);
  if (!String(body.name || "").trim() || !String(body.partNumber || "").trim()) {
    throw new ApiError(400, "Name and part number are required");
  }
  const part = await prisma.$transaction((tx) => createPartRecord(tx, auth, body, req, "manual"));
  return serializePart(part, auth);
};

const updatePart = async (auth, id, body, req) => {
  requireManage(auth);
  const updated = await prisma.$transaction(async (tx) => {
    await lockPart(tx, auth.companyId, id);
    const current = await loadPart(auth.companyId, id, tx);
    const data = {};
    if (body.name != null) data.name = String(body.name).trim();
    if (body.partNumber != null) data.partNumber = String(body.partNumber).trim();
    if (body.unit != null) data.unit = body.unit;
    if (body.minQuantity != null) data.minimumStockLevel = qty(parseDanishNumber(body.minQuantity) ?? 0);
    if (body.location !== undefined) data.locationName = body.location || null;
    if (body.category !== undefined) data.category = body.category || null;
    if (canReadInventoryCost(auth)) {
      if (body.purchasePrice !== undefined) data.purchasePrice = money(parseDanishNumber(body.purchasePrice));
      if (body.marginPercent !== undefined) data.marginPercent = money(parseDanishNumber(body.marginPercent));
    }
    if (body.unitPrice !== undefined) data.unitPrice = money(parseDanishNumber(body.unitPrice) ?? 0) ?? 0;
    const meta = { ...metadataOf(current) };
    if (body.machineIds) meta.machineIds = body.machineIds;
    if (body.notes !== undefined) meta.notes = body.notes;
    data.metadata = meta;
    await tx.inventoryPart.update({ where: { id }, data });
    let part = await loadPart(auth.companyId, id, tx);
    if (body.quantity != null) {
      const nextQty = qty(parseDanishNumber(body.quantity) ?? 0);
      const delta = qty(nextQty - Number(part.quantityInStock));
      if (delta !== 0) {
        part = (await writeMovement(tx, {
          companyId: auth.companyId,
          part,
          type: "adjustment",
          delta,
          actorUserId: auth.userId,
          sourceType: "adjustment",
          sourceId: id,
        })).part;
      }
    }
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "inventory_part",
      entityId: id,
      details: { fields: Object.keys(body) },
      ...auditCtx(req),
    });
    return part;
  });
  return serializePart(updated, auth);
};

const deletePart = async (auth, id, req) => {
  requireManage(auth);
  await prisma.$transaction(async (tx) => {
    await lockPart(tx, auth.companyId, id);
    const part = await loadPart(auth.companyId, id, tx);
    if (qty(part.quantityReserved) > 0) throw new ApiError(409, "Release reservations before deleting");
    await tx.inventoryPart.update({ where: { id }, data: { deletedAt: new Date(), status: "archived" } });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "delete",
      entityType: "inventory_part",
      entityId: id,
      details: { soft: true },
      ...auditCtx(req),
    });
  });
};

const consumeLockedPart = async (tx, auth, id, body, req) => {
  const amount = qty(parseDanishNumber(body.quantity) ?? 0);
  if (amount <= 0) throw new ApiError(400, "Quantity must be positive");
  await lockPart(tx, auth.companyId, id);
  const part = await loadPart(auth.companyId, id, tx);
  const available = qty(Number(part.quantityInStock) - Number(part.quantityReserved));
  if (amount > available) throw new ApiError(409, "Insufficient stock");
  const written = await writeMovement(tx, {
    companyId: auth.companyId,
    part,
    type: "consumption",
    delta: -amount,
    actorUserId: auth.userId,
    sourceType: body.sale ? body.sale.source || "direct" : body.sourceType || "consumption",
    sourceId: body.sale?.offerId || body.sourceId || id,
    note: body.note,
  });
  const updated = written.part;
  let saleLine = null;
  if (body.sale) {
    const unitSalePrice = money(parseDanishNumber(body.sale.unitSalePrice) ?? part.unitPrice) ?? 0;
    saleLine = await tx.inventorySaleLine.create({
      data: {
        companyId: auth.companyId,
        inventoryPartId: id,
        stockMovementId: written.movement.id,
        partName: body.sale.partName || part.name,
        partNumber: body.sale.partNumber || part.partNumber || "",
        quantity: amount,
        unitSalePrice,
        lineTotal: money(amount * unitSalePrice) ?? 0,
        locationSnapshot: part.locationName,
        source: body.sale.source === "offer" ? "offer" : "direct",
        offerId: body.sale.offerId || null,
        actorUserId: auth.userId,
      },
    });
  }
  await recordAuditLog({
    tx,
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "update",
    entityType: "inventory_part",
    entityId: id,
    details: { consume: amount },
    ...auditCtx(req),
  });
  return { part: updated, saleLine };
};

const consumePart = async (auth, id, body, req) => {
  requireConsume(auth);
  const result = await prisma.$transaction((tx) => consumeLockedPart(tx, auth, id, body, req));
  return {
    part: serializePart(result.part, auth),
    saleLine: result.saleLine ? serializeSaleLine(result.saleLine) : null,
  };
};

const offerConsumeSignature = (lines) =>
  lines
    .map((line) => `${line.inventoryPartId}:${qty(line.quantity)}`)
    .sort()
    .join("|");

const consumeOffer = async (auth, body, req) => {
  requireConsume(auth);
  const offerId = String(body.offerId || "").trim();
  if (!offerId) throw new ApiError(400, "Offer id is required");
  const items = Array.isArray(body.parts) ? body.parts : [];
  if (!items.length) throw new ApiError(400, "No parts to consume");

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`offer-consume:${auth.companyId}:${offerId}`}))`;
    const existing = await tx.inventorySaleLine.findMany({
      where: { companyId: auth.companyId, offerId, source: "offer" },
    });
    if (existing.length) {
      const requested = items.map((item) => ({
        inventoryPartId: item.inventoryPartId,
        quantity: qty(parseDanishNumber(item.quantity) ?? 0),
      }));
      if (offerConsumeSignature(existing) !== offerConsumeSignature(requested)) {
        throw new ApiError(409, "Offer stock was already consumed with different parts");
      }
      return { alreadyConsumed: true, saleLines: existing };
    }

    const ordered = [...items].sort((a, b) => String(a.inventoryPartId).localeCompare(String(b.inventoryPartId)));
    const saleLines = [];
    for (const item of ordered) {
      const consumed = await consumeLockedPart(
        tx,
        auth,
        item.inventoryPartId,
        {
          quantity: item.quantity,
          sale: {
            unitSalePrice: item.unitSalePrice,
            lineTotal: item.lineTotal,
            partName: item.partName,
            partNumber: item.partNumber,
            source: "offer",
            offerId,
          },
        },
        req
      );
      saleLines.push(consumed.saleLine);
    }
    return { alreadyConsumed: false, saleLines };
  });

  return {
    alreadyConsumed: result.alreadyConsumed,
    saleLines: result.saleLines.map(serializeSaleLine),
  };
};

const changeQuantity = async (auth, id, body, req) => {
  requireConsume(auth);
  const delta = qty(parseDanishNumber(body.delta) ?? 0);
  if (delta === 0) return serializePart(await loadPart(auth.companyId, id), auth);
  if (delta > 0) {
    const consumed = await consumePart(auth, id, { quantity: delta, sourceType: body.sourceType, sourceId: body.sourceId }, req);
    return consumed.part;
  }
  const updated = await prisma.$transaction(async (tx) => {
    const part = await applyQuantityChange(tx, {
      companyId: auth.companyId,
      partId: id,
      delta: Math.abs(delta),
      type: "return",
      actorUserId: auth.userId,
      sourceType: body.sourceType || "return",
      sourceId: body.sourceId || id,
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "inventory_part",
      entityId: id,
      details: { return: Math.abs(delta) },
      ...auditCtx(req),
    });
    return part;
  });
  return serializePart(updated, auth);
};

const importParts = async (auth, body, req) => {
  requireManage(auth);
  const items = Array.isArray(body.parts) ? body.parts : [];
  if (!items.length) throw new ApiError(400, "No parts to import");
  if (items.length > 5000) throw new ApiError(400, "Import batch is too large");
  const created = await prisma.$transaction(async (tx) => {
    const rows = [];
    for (const item of items) {
      if (!String(item.name || "").trim() && !String(item.partNumber || "").trim()) continue;
      rows.push(
        await createPartRecord(
          tx,
          auth,
          {
            ...item,
            name: item.name || item.partNumber,
            partNumber: item.partNumber || item.name,
          },
          req,
          "import"
        )
      );
    }
    return rows;
  });
  return created.map((row) => serializePart(row, auth));
};

const listMovements = async (auth, query = {}) => {
  requireRead(auth);
  const where = { companyId: auth.companyId };
  if (query.inventoryPartId) where.inventoryPartId = query.inventoryPartId;
  const rows = await prisma.stockMovement.findMany({
    where,
    orderBy: { occurredAt: "desc" },
    take: 500,
  });
  return rows.map((row) => serializeMovement(row, auth));
};

const listSaleLines = async (auth) => {
  requireRead(auth);
  const rows = await prisma.inventorySaleLine.findMany({
    where: { companyId: auth.companyId },
    orderBy: { occurredAt: "desc" },
    take: 2000,
  });
  return rows.map(serializeSaleLine);
};

const createReservation = async (auth, id, body, req) => {
  requireManage(auth);
  const amount = qty(parseDanishNumber(body.quantity) ?? 0);
  if (amount <= 0) throw new ApiError(400, "Quantity must be positive");
  const reservation = await prisma.$transaction(async (tx) => {
    await lockPart(tx, auth.companyId, id);
    const part = await loadPart(auth.companyId, id, tx);
    const available = qty(Number(part.quantityInStock) - Number(part.quantityReserved));
    if (amount > available) throw new ApiError(409, "Insufficient available stock");
    const created = await tx.inventoryReservation.create({
      data: {
        companyId: auth.companyId,
        inventoryPartId: id,
        quantity: amount,
        note: body.note || null,
        actorUserId: auth.userId,
      },
    });
    await tx.inventoryPart.update({
      where: { id },
      data: { quantityReserved: qty(Number(part.quantityReserved) + amount) },
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "inventory_reservation",
      entityId: created.id,
      details: { inventoryPartId: id, quantity: amount },
      ...auditCtx(req),
    });
    return created;
  });
  return serializeReservation(reservation);
};

const releaseReservation = async (auth, reservationId, req) => {
  requireManage(auth);
  const released = await prisma.$transaction(async (tx) => {
    const existing = await tx.inventoryReservation.findFirst({
      where: { id: reservationId, companyId: auth.companyId },
    });
    if (!existing) throw new ApiError(404, "Reservation not found");
    await lockPart(tx, auth.companyId, existing.inventoryPartId);
    const reservation = await tx.inventoryReservation.findFirst({
      where: { id: reservationId, companyId: auth.companyId, status: "active" },
    });
    if (!reservation) throw new ApiError(404, "Reservation not found");
    const part = await loadPart(auth.companyId, reservation.inventoryPartId, tx);
    const transitioned = await tx.inventoryReservation.updateMany({
      where: { id: reservation.id, companyId: auth.companyId, status: "active" },
      data: { status: "released", releasedAt: new Date() },
    });
    if (transitioned.count !== 1) throw new ApiError(409, "Reservation was already released");
    const updated = await tx.inventoryReservation.findFirst({
      where: { id: reservation.id, companyId: auth.companyId },
    });
    await tx.inventoryPart.update({
      where: { id: part.id },
      data: { quantityReserved: qty(Math.max(0, Number(part.quantityReserved) - Number(reservation.quantity))) },
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "inventory_reservation",
      entityId: reservation.id,
      details: { released: true },
      ...auditCtx(req),
    });
    return updated;
  });
  return serializeReservation(released);
};

const listReservations = async (auth, query = {}) => {
  requireRead(auth);
  const where = { companyId: auth.companyId, status: "active" };
  if (query.inventoryPartId) where.inventoryPartId = query.inventoryPartId;
  const rows = await prisma.inventoryReservation.findMany({
    where,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(serializeReservation);
};

const sumPartsByInventoryId = (parts = []) => {
  const map = new Map();
  for (const part of parts) {
    if (!part.inventoryPartId) continue;
    map.set(part.inventoryPartId, qty((map.get(part.inventoryPartId) || 0) + Number(part.quantity || 0)));
  }
  return map;
};

const applyTimeEntryPartDelta = async (tx, auth, timeEntryId, beforeParts, afterParts) => {
  const before = sumPartsByInventoryId(beforeParts);
  const after = sumPartsByInventoryId(afterParts);
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const partId of ids) {
    const delta = qty((after.get(partId) || 0) - (before.get(partId) || 0));
    if (delta === 0) continue;
    await applyQuantityChange(tx, {
      companyId: auth.companyId,
      partId,
      delta: -delta,
      type: delta > 0 ? "consumption" : "return",
      actorUserId: auth.userId,
      sourceType: "time_entry",
      sourceId: timeEntryId,
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "inventory_part",
      entityId: partId,
      details: { timeEntryId, quantityDelta: -delta },
    });
  }
};

module.exports = {
  listParts,
  getPart,
  createPart,
  updatePart,
  deletePart,
  consumePart,
  consumeOffer,
  changeQuantity,
  importParts,
  listMovements,
  listSaleLines,
  createReservation,
  releaseReservation,
  listReservations,
  applyTimeEntryPartDelta,
  serializePart,
};
