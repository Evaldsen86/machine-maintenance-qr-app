const { prisma } = require("../lib/prisma");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toRow = (item, index) => ({
  type: item.type,
  brand: item.brand || null,
  model: item.model,
  serialNumber: item.serialNumber || null,
  year: item.year || null,
  nextServiceDate: item.nextServiceDate || null,
  lastServiceDate: item.lastServiceDate || null,
  specifications: item.specifications || {},
  images: Array.isArray(item.images) ? item.images : [],
  models3D: Array.isArray(item.models3D) ? item.models3D : [],
  manuals: Array.isArray(item.manuals) ? item.manuals : [],
  sortOrder: index,
});

const replaceEquipment = async (tx, { companyId, machineId, equipment }) => {
  if (!Array.isArray(equipment)) return;
  const existing = await tx.machineEquipment.findMany({
    where: { companyId, machineId, deletedAt: null },
    select: { id: true },
  });
  const keep = new Set();
  for (let index = 0; index < equipment.length; index += 1) {
    const item = equipment[index];
    const data = toRow(item, index);
    if (item.id && UUID.test(item.id) && existing.some((row) => row.id === item.id)) {
      await tx.machineEquipment.update({
        where: { id: item.id },
        data: { ...data, deletedAt: null },
      });
      keep.add(item.id);
    } else {
      const created = await tx.machineEquipment.create({
        data: { ...data, companyId, machineId },
      });
      keep.add(created.id);
    }
  }
  const removeIds = existing.filter((row) => !keep.has(row.id)).map((row) => row.id);
  if (removeIds.length) {
    await tx.machineEquipment.updateMany({
      where: { companyId, machineId, id: { in: removeIds } },
      data: { deletedAt: new Date() },
    });
  }
};

const listEquipment = (companyId, machineId) =>
  prisma.machineEquipment.findMany({
    where: { companyId, machineId, deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

module.exports = { replaceEquipment, listEquipment };
