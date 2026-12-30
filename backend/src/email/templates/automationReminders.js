const { renderLayout } = require("./layout");
const { formatDuration } = require("./timeEntrySubmitted");

const MAX_ROWS = 10;
const oneLine = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").trim();

const formatLocal = (value, timeZone) => {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("da-DK", {
    timeZone: timeZone || "UTC",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const hoursLabel = (h) => `${String(h).replace(".", ",")} ${Number(h) === 1 ? "time" : "timer"}`;

const finish = ({ title, subject, intro, rows, actionUrl, body }) => {
  const { html, text } = renderLayout({ title, intro, rows, actionText: "Åbn Maskiina", actionUrl });
  return { title, body: body || intro, subject: oneLine(subject || title), html, text };
};

/** @param {{ kind: string, items: object[], thresholdHours: number, timezone: string, actionUrl?: string }} data */
const renderReminder = ({ kind, items, thresholdHours, timezone, actionUrl }) => {
  const first = items[0] || {};
  const limit = hoursLabel(thresholdHours);
  const where = first.machineName ? ` på ${first.machineName}` : "";

  if (kind === "timer_owner" || kind === "timer_escalation") {
    const owner = kind === "timer_owner";
    const started = formatLocal(first.startTime, timezone);
    return finish({
      title: owner ? "Din timer kører stadig" : "En timer kører stadig",
      subject: owner ? "Din timer kører stadig" : `Timer kører stadig — ${first.employeeName}`,
      intro: owner
        ? `Din tidsregistrering har kørt i mere end ${limit}. Stop timeren, hvis du er færdig med arbejdet.`
        : `Tidsregistreringen for ${first.employeeName} har kørt i mere end ${limit}.`,
      body: owner
        ? `Timeren${where} startede ${started} og kører stadig.`
        : `${first.employeeName} har en timer${where}, der har kørt siden ${started}.`,
      rows: [
        { label: "Medarbejder", value: owner ? "" : first.employeeName },
        { label: "Startet", value: started },
        { label: "Maskine", value: first.machineName || "" },
        { label: "Opgave", value: first.taskTitle || "" },
      ],
      actionUrl,
    });
  }

  const n = items.length;
  const what = n === 1 ? "1 tidsregistrering" : `${n} tidsregistreringer`;
  const rows = items.slice(0, MAX_ROWS).map((i) => ({
    label: i.employeeName,
    value: [formatLocal(i.startTime, timezone), formatDuration(i.durationMinutes), i.machineName].filter(Boolean).join(" · "),
  }));
  if (n > MAX_ROWS) rows.push({ label: "Flere", value: `og ${n - MAX_ROWS} mere` });
  return finish({
    title: "Påmindelse: tid afventer godkendelse",
    subject: `Påmindelse: ${what} afventer godkendelse`,
    intro: `${what} har ventet på godkendelse i mere end ${limit}.`,
    body:
      n === 1
        ? `En tidsregistrering fra ${first.employeeName} har ventet på godkendelse i mere end ${limit}.`
        : `${what} har ventet på godkendelse i mere end ${limit}.`,
    rows,
    actionUrl,
  });
};

module.exports = { renderReminder, formatLocal };
