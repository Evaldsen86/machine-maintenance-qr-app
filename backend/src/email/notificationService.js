const env = require("../config/env");
const { getSetting } = require("../services/notificationSettingsService");
const { resolveRecipients } = require("./recipientResolver");
const { enqueueEmail } = require("./emailOutboxService");
const { processEmailOutboxAsync } = require("./emailDispatcher");
const { renderTimeEntrySubmitted } = require("./templates/timeEntrySubmitted");
const { NOTIFICATION_TYPES } = require("./notificationTypes");

/**
 * After a successful time-entry submit: enqueue emails if company setting enabled.
 * Never throws — submit must succeed even if notification fails.
 *
 * @param {object} entry - submitted time entry with user/machine/task includes
 * @param {object} auth
 * @param {object} [req]
 */
const notifyTimeEntrySubmitted = async (entry, auth, req) => {
  try {
    const notificationType = NOTIFICATION_TYPES.TIME_ENTRY_SUBMITTED;
    const setting = await getSetting(auth.companyId, notificationType);

    if (!setting.enabled) {
      return { enqueued: 0, reason: "disabled" };
    }

    const recipients = await resolveRecipients(auth.companyId, setting.recipientConfig);
    if (recipients.length === 0) {
      return { enqueued: 0, reason: "no_recipients" };
    }

    const submittedAt = entry.submittedAt || new Date();
    const actionUrl = `${env.appPublicUrl.replace(/\/$/, "")}/tidsregistrering`;

    const templateData = {
      employeeName: entry.user?.fullName || "Medarbejder",
      startTime: entry.startTime,
      durationMinutes: entry.durationMinutes,
      machineName: entry.machine?.name || null,
      taskTitle: entry.task?.title || null,
      description: entry.description || null,
      actionUrl,
    };

    const { subject, html, text } = renderTimeEntrySubmitted(templateData);
    const auditContext = req
      ? { ipAddress: req.ip, userAgent: req.get("user-agent") }
      : {};

    let enqueued = 0;
    for (const recipient of recipients) {
      // Include submittedAt so reject → resubmit can notify again; duplicate keys no-op.
      const idempotencyKey = [
        notificationType,
        auth.companyId,
        entry.id,
        new Date(submittedAt).toISOString(),
        recipient.email,
      ].join(":");

      const row = await enqueueEmail({
        companyId: auth.companyId,
        notificationType,
        entityType: "time_entry",
        entityId: entry.id,
        recipientEmail: recipient.email,
        recipientUserId: recipient.userId,
        subject,
        bodyText: text,
        bodyHtml: html,
        templateData,
        idempotencyKey,
        actorUserId: auth.userId,
        auditContext,
      });
      if (row) enqueued += 1;
    }

    if (enqueued > 0) {
      processEmailOutboxAsync();
    }

    return { enqueued };
  } catch (err) {
    console.error(
      "[email] notifyTimeEntrySubmitted failed (submit already committed):",
      err.message || err
    );
    return { enqueued: 0, error: err.message || String(err) };
  }
};

module.exports = { notifyTimeEntrySubmitted };
