require("../config/env");
const bcrypt = require("bcryptjs");
const { prisma } = require("../lib/prisma");
const { requireSeedPassword } = require("../config/security");

const isProduction = process.env.NODE_ENV === "production";
if (isProduction && process.env.SEED_RESET_PASSWORDS === "true") {
  throw new Error("SEED_RESET_PASSWORDS is not allowed in production");
}
const resetPasswords = !isProduction && process.env.SEED_RESET_PASSWORDS === "true";

const ADMIN_ROLE_CODE = "admin";
const LEADER_ROLE_CODE = "leader";
const TECHNICIAN_ROLE_CODE = "technician";
const FINANCE_ROLE_CODE = "finance";
const EXTRA_ROLES = [
  ["mechanic", "Mekaniker", "Mechanic"],
  ["blacksmith", "Smed", "Blacksmith"],
  ["lagermand", "Lagermand", "Warehouse"],
  ["driver", "Chauffør", "Driver"],
];

const upsertRole = async (companyId, code, name, description) =>
  prisma.role.upsert({
    where: { companyId_code: { companyId, code } },
    update: { name, description, deletedAt: null, isSystem: true },
    create: { companyId, code, name, description, isSystem: true },
  });

const upsertUserWithRole = async ({ companyId, roleId, email, fullName, passwordHash, isCompanyAdmin = false }) => {
  const user = await prisma.user.upsert({
    where: { companyId_email: { companyId, email } },
    // Rerunning the seed never silently resets an existing account.
    update: resetPasswords
      ? { fullName, passwordHash, status: "active", isCompanyAdmin, deletedAt: null }
      : {},
    create: {
      companyId,
      email,
      fullName,
      passwordHash,
      status: "active",
      isCompanyAdmin,
    },
  });

  // Prisma rejects null inside a compound unique key, so upsert cannot be used here.
  const assignment = { companyId, userId: user.id, roleId, permissionId: null };
  const existingAssignment = await prisma.userRole.findFirst({ where: assignment });
  if (!existingAssignment) {
    await prisma.userRole.create({ data: assignment });
  }

  return user;
};

const run = async () => {
  const companySlug = process.env.SEED_COMPANY_SLUG || "default-company";
  const companyName = process.env.SEED_COMPANY_NAME || "Maskiina Internal";
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || "admin@maskiina.local").toLowerCase();
  const adminPassword = requireSeedPassword(process.env, "SEED_ADMIN_PASSWORD");
  const adminName = process.env.SEED_ADMIN_NAME || "Initial Admin";
  const leaderEmail = (process.env.SEED_LEADER_EMAIL || "leader@maskiina.local").toLowerCase();
  const leaderPassword = (isProduction ? null : requireSeedPassword(process.env, "SEED_LEADER_PASSWORD"));
  const leaderName = process.env.SEED_LEADER_NAME || "Workshop Leader";
  const techEmail = (process.env.SEED_TECH_EMAIL || "tech@maskiina.local").toLowerCase();
  const techPassword = (isProduction ? null : requireSeedPassword(process.env, "SEED_TECH_PASSWORD"));
  const techName = process.env.SEED_TECH_NAME || "Test Technician";
  const financeEmail = (process.env.SEED_FINANCE_EMAIL || "finance@maskiina.local").toLowerCase();
  const financePassword = isProduction ? null : requireSeedPassword(process.env, "SEED_FINANCE_PASSWORD");
  const financeName = process.env.SEED_FINANCE_NAME || "Finance User";

  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const company = await prisma.company.upsert({
    where: { slug: companySlug },
    update: resetPasswords ? { name: companyName, deletedAt: null } : {},
    create: {
      slug: companySlug,
      name: companyName,
      status: "active",
    },
  });

  const role = await upsertRole(company.id, ADMIN_ROLE_CODE, "Administrator", "Company administrator with full access");
  const leaderRole = await upsertRole(company.id, LEADER_ROLE_CODE, "Leader", "Workshop leader — approves time entries");
  const techRole = await upsertRole(
    company.id,
    TECHNICIAN_ROLE_CODE,
    "Technician",
    "Technician — registers and submits time"
  );
  const financeRole = await upsertRole(
    company.id,
    FINANCE_ROLE_CODE,
    "Økonomi",
    "Finance — reads machines and all time entries; cannot register or approve time"
  );
  for (const [code, name, description] of EXTRA_ROLES) {
    await upsertRole(company.id, code, name, description);
  }

  const admin = await upsertUserWithRole({
    companyId: company.id,
    roleId: role.id,
    email: adminEmail,
    fullName: adminName,
    passwordHash,
    isCompanyAdmin: true,
  });

  if (isProduction) {
    // Production only bootstraps the first administrator.
    console.log(`Seed complete. Company: ${company.name}. Admin email: ${admin.email}`);
    return;
  }

  const leaderPasswordHash = await bcrypt.hash(leaderPassword, 12);
  const techPasswordHash = await bcrypt.hash(techPassword, 12);

  const leader = await upsertUserWithRole({
    companyId: company.id,
    roleId: leaderRole.id,
    email: leaderEmail,
    fullName: leaderName,
    passwordHash: leaderPasswordHash,
  });

  const technician = await upsertUserWithRole({
    companyId: company.id,
    roleId: techRole.id,
    email: techEmail,
    fullName: techName,
    passwordHash: techPasswordHash,
  });

  const financePasswordHash = await bcrypt.hash(financePassword, 12);
  const finance = await upsertUserWithRole({
    companyId: company.id,
    roleId: financeRole.id,
    email: financeEmail,
    fullName: financeName,
    passwordHash: financePasswordHash,
  });

  console.log("Seed complete");
  console.log(`Company: ${company.name} (${company.slug})`);
  console.log(`Admin email: ${admin.email}`);
  console.log(`Leader email: ${leader.email}`);
  console.log(`Technician email: ${technician.email}`);
  console.log(`Finance email: ${finance.email}`);
  console.log("Passwords are from SEED_*_PASSWORD environment variables");
};

run()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

