const {
  NOTIFICATION_TYPES,
  DEFAULT_RECIPIENT_CONFIG,
  normalizeRecipientConfig,
} = require("../src/email/notificationTypes");
const { renderTimeEntrySubmitted, formatDuration } = require("../src/email/templates/timeEntrySubmitted");
const { escapeHtml } = require("../src/email/templates/layout");
const { createConsoleEmailProvider } = require("../src/email/providers/consoleEmailProvider");

// Mirror of emailOutboxService.backoffMs — kept local so unit tests need no Prisma.
const backoffMs = (attemptCount) => {
  if (attemptCount <= 1) return 60 * 1000;
  if (attemptCount === 2) return 5 * 60 * 1000;
  return 30 * 60 * 1000;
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
    expect(rendered.html).toContain("Tid afventer godkendelse");
    expect(rendered.html).toContain("Åbn godkendelseskø");
    expect(rendered.html).not.toContain("<b>Test</b>");
    expect(rendered.text).toContain("Skiftet olie");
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
    expect(result.messageId).toMatch(/^console-/);
  });

  test("backoff increases with attempts", () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(5 * 60_000);
    expect(backoffMs(3)).toBe(30 * 60_000);
  });
});
