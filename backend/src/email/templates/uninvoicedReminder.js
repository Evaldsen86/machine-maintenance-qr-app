const { renderLayout } = require("./layout");

const oneLine = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").trim();

const formatAmount = (amount) =>
  new Intl.NumberFormat("da-DK", { style: "currency", currency: "DKK" }).format(Number(amount || 0));

const renderUninvoicedReminder = ({ thresholdDays, description, customerName, amount, ageDays, actionUrl }) => {
  const title = `Påmindelse: ufaktureret arbejde i ${thresholdDays} dage`;
  const intro = `En godkendt kilde har været klar til fakturering i ${ageDays} dage og er stadig ikke faktureret.`;
  const { html, text } = renderLayout({
    title,
    intro,
    rows: [
      { label: "Beskrivelse", value: description || "" },
      { label: "Kunde", value: customerName || "Ikke angivet" },
      { label: "Beløb", value: formatAmount(amount) },
      { label: "Alder", value: `${ageDays} dage` },
      { label: "Trin", value: `${thresholdDays} dage` },
    ],
    actionText: "Åbn fakturaer",
    actionUrl,
  });
  return { title, subject: oneLine(title), html, text, body: intro };
};

module.exports = { renderUninvoicedReminder };
