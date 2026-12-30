const { Prisma } = require("@prisma/client");

/** UTC value for raw SQL against Prisma's TIMESTAMP(3) columns, independent of the session time zone. */
const ts = (date) => Prisma.sql`(${new Date(date).toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

module.exports = { ts };
