const DEFAULT_FINANCE = {
  payrollStatus: "not_eligible",
  billingStatus: "not_billable",
};

const fieldsFromLegacyStatus = (status, { endTime = null, archivedAt = null } = {}) => {
  const base = { ...DEFAULT_FINANCE, archivedAt: archivedAt || null };

  switch (status) {
    case "draft":
      return { ...base, status: "draft", approvalStatus: "draft" };
    case "active":
      return endTime
        ? { ...base, status: "active", approvalStatus: "draft" }
        : { ...base, status: "active", approvalStatus: "running" };
    case "submitted":
      return { ...base, status: "submitted", approvalStatus: "submitted" };
    case "correction_requested":
      return { ...base, status: "correction_requested", approvalStatus: "correction_requested" };
    case "rejected":
      return { ...base, status: "rejected", approvalStatus: "rejected" };
    case "approved":
      return {
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "not_billable",
        archivedAt: null,
      };
    case "exported_to_payroll":
      return {
        status: "exported_to_payroll",
        approvalStatus: "approved",
        payrollStatus: "exported",
        billingStatus: "not_billable",
        archivedAt: null,
      };
    case "invoiced":
      return {
        status: "invoiced",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "billed",
        archivedAt: null,
      };
    case "archived":
      return {
        ...base,
        status: "archived",
        approvalStatus: "rejected",
        archivedAt: archivedAt || new Date(),
      };
    default:
      return { ...base, status: status || "draft", approvalStatus: "draft" };
  }
};

const computeLegacyStatus = (entry) => {
  if (!entry) return entry;
  if (entry.archivedAt || entry.status === "archived") return "archived";
  if (entry.billingStatus === "billed" || entry.billingStatus === "partially_billed") return "invoiced";
  if (entry.payrollStatus === "exported") return "exported_to_payroll";
  if (entry.approvalStatus === "running") return "active";
  // A stopped timer keeps the legacy "active" value until it is submitted.
  if (entry.approvalStatus === "draft" && (entry.status === "active" || entry.endTime)) return "active";
  if (entry.approvalStatus) return entry.approvalStatus;
  return entry.status;
};

const serializeTimeEntry = (entry) => {
  if (!entry) return entry;
  return { ...entry, status: computeLegacyStatus(entry) };
};

const serializeTimeEntries = (entries) => (entries || []).map(serializeTimeEntry);

const isRunningTimer = (entry) =>
  Boolean(entry) &&
  !entry.deletedAt &&
  !entry.endTime &&
  (entry.approvalStatus === "running" || (entry.approvalStatus == null && entry.status === "active"));

const technicianCanEdit = (entry) => {
  if (!entry || entry.archivedAt) return false;
  const approval = entry.approvalStatus || (entry.status === "active" ? (entry.endTime ? "draft" : "running") : entry.status);
  return approval === "draft" || approval === "running" || approval === "correction_requested";
};

const approvedFinance = (billableMinutes) => ({
  payrollStatus: "eligible",
  billingStatus: billableMinutes > 0 ? "unbilled" : "not_billable",
});

module.exports = {
  fieldsFromLegacyStatus,
  computeLegacyStatus,
  serializeTimeEntry,
  serializeTimeEntries,
  isRunningTimer,
  technicianCanEdit,
  approvedFinance,
};
