const {
  NOTIFICATION_TYPES,
  DEFAULT_RECIPIENT_CONFIG,
  normalizeRecipientConfig,
} = require("../src/email/notificationTypes");
const { renderTimeEntrySubmitted, formatDuration } = require("../src/email/templates/timeEntrySubmitted");
const { escapeHtml } = require("../src/email/templates/layout");
const { createConsoleEmailProvider } = require("../src/email/providers/consoleEmailProvider");
const {
  shouldSendAfterClaim,
  parseProcessingStaleMs,
  parseMaxAttempts,
  DEFAULT_PROCESSING_STALE_MS,
  MIN_PROCESSING_STALE_MS,
  DEFAULT_MAX_ATTEMPTS,
} = require("../src/email/emailAttemptPolicy");
const { processClaimedOutboxRow, buildSendHeaders } = require("../src/email/emailRowProcessor");

// Mirror of outbox helpers (avoid loading Prisma in unit tests).
const backoffMs = (attemptCount) => {
  if (attemptCount <= 1) return 60 * 1000;
  if (attemptCount === 2) return 5 * 60 * 1000;
  return 30 * 60 * 1000;
};

const isClaimCandidate = (row, opts = {}) => {
  const now = opts.now || new Date();
  const staleBefore = opts.staleBefore || new Date(now.getTime() - 5 * 60 * 1000);
  if (new Date(row.scheduledAt).getTime() > now.getTime()) return false;
  if (row.status === "pending") return true;
  if (row.status === "failed") return row.attemptCount < row.maxAttempts;
  if (row.status === "processing") {
    return new Date(row.updatedAt).getTime() <= staleBefore.getTime();
  }
  return false;
};

describe("email notification unit helpers", () => {
  test("normalizeRecipientConfig defaults and lowercases emails/roles", () => {
    const cfg = normalizeRecipientConfig({
      userIds: ["a"],
      roleCodes: ["Leader", "ADMIN"],
      externalEmails: [" Finance@Example.com "],
    });
    expect(cfg.roleCodes).toEqual(["leader", "admin"]);
    expect(cfg.externalEmails).toEqual(["finance@example.com"]);
    expect(DEFAULT_RECIPIENT_CONFIG.roleCodes).toContain("leader");
    expect(NOTIFICATION_TYPES.TIME_ENTRY_SUBMITTED).toBe("time_entry_submitted");
  });

  test("formatDuration and template escape sensitive markup", () => {
    expect(formatDuration(90)).toBe("1 t 30 min");
    expect(escapeHtml(`<script>alert("x")</script>`)).not.toContain("<script>");
    const rendered = renderTimeEntrySubmitted({
      employeeName: "Lars <b>Test</b>",
      startTime: new Date("2026-08-01T10:00:00Z"),
      durationMinutes: 60,
      machineName: "Kran 1",
      taskTitle: "Service",
      description: "Skiftet olie",
      actionUrl: "http://localhost:5173/tidsregistrering",
    });
    expect(rendered.subject).toContain("Lars");
    expect(rendered.html).not.toContain("<b>Test</b>");
  });

  test("console provider previews without throwing", async () => {
    const provider = createConsoleEmailProvider();
    const result = await provider.send({
      to: "leader@maskiina.local",
      subject: "Test",
      text: "Hello",
      html: "<p>Hello</p>",
    });
    expect(result.previewOnly).toBe(true);
  });

  test("backoff increases with attempts", () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(5 * 60_000);
    expect(backoffMs(3)).toBe(30 * 60_000);
  });

  test("stale processing rows are claim candidates; fresh processing are not", () => {
    const now = new Date("2026-08-06T12:00:00Z");
    const staleBefore = new Date("2026-08-06T11:55:00Z");
    expect(
      isClaimCandidate(
        {
          status: "processing",
          scheduledAt: "2026-08-06T11:00:00Z",
          updatedAt: "2026-08-06T11:50:00Z",
          attemptCount: 1,
          maxAttempts: 3,
        },
        { now, staleBefore }
      )
    ).toBe(true);
    expect(
      isClaimCandidate(
        {
          status: "processing",
          scheduledAt: "2026-08-06T11:00:00Z",
          updatedAt: "2026-08-06T11:59:00Z",
          attemptCount: 1,
          maxAttempts: 3,
        },
        { now, staleBefore }
      )
    ).toBe(false);
  });
});

describe("attempt-count semantics (increment on claim)", () => {
  test("shouldSendAfterClaim: > is required, not >= (maxAttempts=3)", () => {
    expect(shouldSendAfterClaim(1, 3)).toBe(true);
    expect(shouldSendAfterClaim(2, 3)).toBe(true);
    expect(shouldSendAfterClaim(3, 3)).toBe(true);
    expect(shouldSendAfterClaim(4, 3)).toBe(false);
  });

  test("shouldSendAfterClaim for maxAttempts=1", () => {
    expect(shouldSendAfterClaim(1, 1)).toBe(true);
    expect(shouldSendAfterClaim(2, 1)).toBe(false);
  });

  const countProviderSends = async (maxAttempts, events) => {
    let attemptCount = 0;
    let sends = 0;
    const sendLog = [];

    for (const event of events) {
      attemptCount += 1;
      const row = {
        id: "outbox-1",
        attemptCount,
        maxAttempts,
        lastError:
          attemptCount > 1 ? "Recovered from interrupted send (stale processing)" : null,
        recipientEmail: "a@b.c",
        subject: "s",
        bodyText: "t",
        notificationType: "time_entry_submitted",
        idempotencyKey: "key-1",
        entityType: "time_entry",
        entityId: "11111111-1111-1111-1111-111111111111",
      };

      const mailer = {
        async send() {
          sends += 1;
          sendLog.push(attemptCount);
          if (event === "fail") throw new Error("SMTP down");
          return { messageId: `m-${attemptCount}` };
        },
      };

      if (event === "crash") {
        if (shouldSendAfterClaim(row.attemptCount, row.maxAttempts)) {
          await mailer.send(row);
        }
        continue;
      }

      await processClaimedOutboxRow(row, mailer, {
        markSent: async () => {},
        markFailed: async () => {},
      });

      if (event === "success") break;
    }

    return { sends, sendLog };
  };

  test("success on first attempt → exactly 1 provider send", async () => {
    const { sends, sendLog } = await countProviderSends(3, ["success"]);
    expect(sends).toBe(1);
    expect(sendLog).toEqual([1]);
  });

  test("failure on all attempts → exactly maxAttempts provider sends", async () => {
    const { sends, sendLog } = await countProviderSends(3, ["fail", "fail", "fail"]);
    expect(sends).toBe(3);
    expect(sendLog).toEqual([1, 2, 3]);
  });

  test("stale processing recovery before exhaustion still allows remaining sends", async () => {
    const { sends, sendLog } = await countProviderSends(3, ["crash", "success"]);
    expect(sends).toBe(2);
    expect(sendLog).toEqual([1, 2]);
  });

  test("stale processing recovery at exhaustion → no extra provider send", async () => {
    const { sends, sendLog } = await countProviderSends(3, [
      "fail",
      "fail",
      "fail",
      "crash",
    ]);
    expect(sends).toBe(3);
    expect(sendLog).toEqual([1, 2, 3]);
  });

  test("maxAttempts=1 → exactly one send then exhaustion without further send", async () => {
    const { sends } = await countProviderSends(1, ["fail", "crash"]);
    expect(sends).toBe(1);
  });

  test("exhausted reclaim marks failed without provider call", async () => {
    let providerCalls = 0;
    const markFailedRows = [];

    const result = await processClaimedOutboxRow(
      {
        id: "o1",
        attemptCount: 4,
        maxAttempts: 3,
        lastError: "Recovered from interrupted send (stale processing)",
        recipientEmail: "x@y.z",
        subject: "s",
        bodyText: "t",
        notificationType: "time_entry_submitted",
        idempotencyKey: "k",
      },
      {
        async send() {
          providerCalls += 1;
          return { messageId: "x" };
        },
      },
      {
        markSent: async () => {},
        markFailed: async (row, err) => {
          markFailedRows.push({ attemptCount: row.attemptCount, err });
        },
      }
    );

    expect(providerCalls).toBe(0);
    expect(result.providerCalled).toBe(false);
    expect(result.failed).toBe(true);
    expect(markFailedRows[0].attemptCount).toBe(4);
    expect(markFailedRows[0].err).toMatch(/Max attempts exceeded/);
  });

  test("buildSendHeaders includes stable outbox id (correlation, not exactly-once)", () => {
    const headers = buildSendHeaders({
      id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      notificationType: "time_entry_submitted",
      idempotencyKey: "time_entry_submitted:c:e:ts:a@b.c",
      entityType: "time_entry",
      entityId: "11111111-1111-1111-1111-111111111111",
    });
    expect(headers["X-Maskiina-Outbox-Id"]).toBe(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    );
  });
});

describe("environment validation", () => {
  test("parseProcessingStaleMs defaults invalid/negative values", () => {
    expect(parseProcessingStaleMs(undefined)).toBe(DEFAULT_PROCESSING_STALE_MS);
    expect(parseProcessingStaleMs("-1")).toBe(DEFAULT_PROCESSING_STALE_MS);
    expect(parseProcessingStaleMs("0")).toBe(DEFAULT_PROCESSING_STALE_MS);
    expect(parseProcessingStaleMs("abc")).toBe(DEFAULT_PROCESSING_STALE_MS);
  });

  test("parseProcessingStaleMs clamps values below minimum to avoid tight loops", () => {
    expect(parseProcessingStaleMs("100")).toBe(MIN_PROCESSING_STALE_MS);
    expect(parseProcessingStaleMs("30000")).toBe(30000);
    expect(parseProcessingStaleMs("300000")).toBe(300000);
  });

  test("parseMaxAttempts validates range", () => {
    expect(parseMaxAttempts(undefined)).toBe(DEFAULT_MAX_ATTEMPTS);
    expect(parseMaxAttempts("0")).toBe(DEFAULT_MAX_ATTEMPTS);
    expect(parseMaxAttempts("1")).toBe(1);
    expect(parseMaxAttempts("3")).toBe(3);
    expect(parseMaxAttempts("999")).toBe(20);
  });
});
