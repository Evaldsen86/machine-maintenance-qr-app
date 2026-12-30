// Capabilities derived from the existing roles and permissions.
const { TECHNICIAN_ROLES, LEADER_ROLES, isAdmin, isLeader, isTechnician } = require("./timeEntryRoles");

const INTERNAL_ROLES = new Set([...LEADER_ROLES, ...TECHNICIAN_ROLES, "driver", "finance"]);
const PERMISSIONS = {
  READ_MACHINES: "machines:read",
  MANAGE_PUBLIC_QR: "public_qr:manage",
};

const has = (auth, code) => Boolean(auth?.permissions?.includes(code));
const isFinance = (auth) => Boolean(auth?.roles?.includes("finance"));

const canReadMachines = (auth) =>
  Boolean(isAdmin(auth) || isTechnician(auth) || auth?.roles?.some((r) => INTERNAL_ROLES.has(r)) || has(auth, PERMISSIONS.READ_MACHINES));
const canManagePublicQr = (auth) => Boolean(isAdmin(auth) || has(auth, PERMISSIONS.MANAGE_PUBLIC_QR));
const isWarehouse = (auth) => Boolean(auth?.roles?.includes("lagermand"));
const canManageInventory = (auth) => Boolean(isAdmin(auth) || isLeader(auth) || isFinance(auth) || isWarehouse(auth));
const canReadInventory = (auth) => Boolean(canManageInventory(auth) || isTechnician(auth));
const canReadInventoryCost = (auth) => Boolean(isAdmin(auth) || isFinance(auth) || isLeader(auth) || isWarehouse(auth));
const canAccessInvoices = (auth) => Boolean(isAdmin(auth) || isLeader(auth) || isWarehouse(auth));

const capabilitiesFor = (auth) => ({
  readMachines: canReadMachines(auth) || canManagePublicQr(auth),
  manageMachines: Boolean(isAdmin(auth)),
  managePublicQr: canManagePublicQr(auth),
  readTimeEntries: Boolean(isLeader(auth) || isTechnician(auth) || isFinance(auth)),
  readAllTimeEntries: Boolean(isLeader(auth) || isFinance(auth)),
  // Automation shows all time entries: leaders may read, only admins may change.
  readAutomation: Boolean(isLeader(auth)),
  manageAutomation: Boolean(isAdmin(auth)),
  manageUsers: Boolean(isAdmin(auth)),
  readCustomers: canReadMachines(auth),
  manageCustomers: Boolean(isLeader(auth)),
  readWorkOrders: canReadMachines(auth),
  manageWorkOrders: Boolean(isLeader(auth)),
  writeTasks: Boolean(isLeader(auth) || isTechnician(auth)),
  manageRates: Boolean(isAdmin(auth) || isFinance(auth)),
  readCostRates: Boolean(isAdmin(auth) || isFinance(auth)),
  readSalesRates: Boolean(isAdmin(auth) || isFinance(auth) || isLeader(auth)),
  exportPayroll: Boolean(isAdmin(auth) || isFinance(auth)),
  readInventory: canReadInventory(auth),
  manageInventory: canManageInventory(auth),
  consumeInventory: canReadInventory(auth),
  readInventoryCost: canReadInventoryCost(auth),
  readInvoices: canAccessInvoices(auth),
  manageInvoices: canAccessInvoices(auth),
});

module.exports = { PERMISSIONS, capabilitiesFor, isFinance };
