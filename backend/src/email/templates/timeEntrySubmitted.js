const { renderLayout } = require("./layout");

const formatDuration = (minutes) => {
  if (minutes == null || Number.isNaN(Number(minutes))) return "";
  const m = Number(minutes);
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h <= 0) return `${rem} min`;
  if (rem === 0) return `${h} t`;
  return `${h} t ${rem} min`;
};

const formatDateDa = (value) => {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("da-DK", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
};

/**
 * @param {object} data
 * @param {string} data.employeeName
 * @param {string|Date} data.startTime
 * @param {number} [data.durationMinutes]
 * @param {string} [data.machineName]
 * @param {string} [data.taskTitle]
 * @param {string} [data.description]
 * @param {string} data.actionUrl
 */
const renderTimeEntrySubmitted = (data) => {
  const subject = `Tid afventer godkendelse — ${data.employeeName}`;
  const { html, text } = renderLayout({
    title: "Tid afventer godkendelse",
    intro:
      "En medarbejder har indsendt en tidsregistrering, som skal godkendes. Åbn Maskiina for at godkende eller afvise registreringen.",
    rows: [
      { label: "Medarbejder", value: data.employeeName || "" },
      { label: "Dato", value: formatDateDa(data.startTime) },
      { label: "Varighed", value: formatDuration(data.durationMinutes) },
      { label: "Maskine", value: data.machineName || "" },
      { label: "Opgave", value: data.taskTitle || "" },
      { label: "Beskrivelse", value: data.description || "" },
    ],
    actionText: "Åbn godkendelseskø",
    actionUrl: data.actionUrl,
  });

  return { subject, html, text };
};

module.exports = { renderTimeEntrySubmitted, formatDuration, formatDateDa };
