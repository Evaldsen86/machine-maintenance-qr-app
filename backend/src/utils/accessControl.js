// Capabilities derived from the existing roles and permissions. No new roles.
const { TECHNICIAN_ROLES, LEADER_ROLES, isAdmin, isLeader, isTechnician } = require("./timeEntryRoles");

const INTERNAL_ROLES = new Set([...LEADER_ROLES, ...TECHNICIAN_ROLES, "driver"]);
const PERMISSIONS = {
  READ_MACHINES: "machines:read",
  MANAGE_PUBLIC_QR: "public_qr:manage",
};

const has = (auth, code) => Boolean(auth?.permissions?.includes(code));

const canReadMachines = (auth) =>
  Boolean(isAdmin(auth) || isTechnician(auth) || auth?.roles?.some((r) => INTERNAL_ROLES.has(r)) || has(auth, PERMISSIONS.READ_MACHINES));
const canManagePublicQr = (auth) => Boolean(isAdmin(auth) || has(auth, PERMISSIONS.MANAGE_PUBLIC_QR));

const capabilitiesFor = (auth) => ({
  readMachines: canReadMachines(auth) || canManagePublicQr(auth),
  manageMachines: Boolean(isAdmin(auth)),
  managePublicQr: canManagePublicQr(auth),
  readTimeEntries: Boolean(isLeader(auth) || isTechnician(auth)),
  readAllTimeEntries: Boolean(isLeader(auth)),
  // Automation shows all time entries: leaders may read, only admins may change.
  readAutomation: Boolean(isLeader(auth)),
  manageAutomation: Boolean(isAdmin(auth)),
});

module.exports = { PERMISSIONS, capabilitiesFor };
