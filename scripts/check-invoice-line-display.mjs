import assert from 'node:assert/strict';
import { displayInvoiceLine } from '../src/utils/invoiceLineDisplay.ts';

const money = (value) => Math.round(Number(value || 0) * 100) / 100;

const ninety = displayInvoiceLine({ quantity: 90, unit: 'minute', unitPrice: 800, lineTotal: 1200 });
assert.equal(ninety.quantity, 1.5);
assert.equal(ninety.unitPrice, 800);
assert.equal(ninety.totalPrice, 1200);
assert.equal(money(ninety.quantity * ninety.unitPrice), ninety.totalPrice);

const one = displayInvoiceLine({ quantity: 1, unit: 'minute', unitPrice: 800, lineTotal: 13.33 });
assert.equal(money(one.quantity * one.unitPrice), one.totalPrice);

console.log('invoice line display agrees for 90 minutes and 1 minute');
