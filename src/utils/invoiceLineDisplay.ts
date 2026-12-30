export type DisplayInvoiceLine = {
  quantity: number;
  unitPrice: number;
  totalPrice: number;
};

const money = (value: number) => Math.round(Number(value || 0) * 100) / 100;

const displayedProduct = (quantity: number, unitPrice: number) => money(quantity * unitPrice);

/**
 * Show quantity and unit price so their product matches the stored line total.
 * Time is stored as minutes at the hourly sales rate. Hours times the hourly
 * rate matches that total when the hour quantity is not rounded away.
 */
export const displayInvoiceLine = (item: {
  quantity: number;
  unit?: string | null;
  unitPrice: number;
  lineTotal: number;
}): DisplayInvoiceLine => {
  const totalPrice = money(item.lineTotal);
  if (item.unit === 'minute') {
    const hours = Number(item.quantity || 0) / 60;
    const hourlyRate = Number(item.unitPrice || 0);
    if (displayedProduct(hours, hourlyRate) === totalPrice) {
      return { quantity: hours, unitPrice: hourlyRate, totalPrice };
    }
    const quantity = Number(item.quantity || 0);
    return {
      quantity,
      unitPrice: quantity ? totalPrice / quantity : 0,
      totalPrice,
    };
  }

  const quantity = Number(item.quantity || 0);
  const unitPrice = Number(item.unitPrice || 0);
  if (displayedProduct(quantity, unitPrice) === totalPrice) {
    return { quantity, unitPrice, totalPrice };
  }
  return {
    quantity,
    unitPrice: quantity ? totalPrice / quantity : unitPrice,
    totalPrice,
  };
};

export const formatInvoiceQuantity = (quantity: number) =>
  quantity.toLocaleString('da-DK', { minimumFractionDigits: 0, maximumFractionDigits: 6 });

export const formatInvoiceUnitPrice = (unitPrice: number) =>
  `${unitPrice.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 6 })} kr.`;
