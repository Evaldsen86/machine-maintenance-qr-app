import assert from 'node:assert/strict';
import { matchUninvoicedSources, selectInvoiceSources } from '../src/utils/invoiceSourceMatch.ts';

const timeId = '11111111-1111-4111-8111-111111111111';
const submittedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const partId = '22222222-2222-4222-8222-222222222222';
const movementId = '33333333-3333-4333-8333-333333333333';
const offerId = '44444444-4444-4444-8444-444444444444';
const saleId = '55555555-5555-4555-8555-555555555555';
const timeItemId = '66666666-6666-4666-8666-666666666666';
const materialItemId = '77777777-7777-4777-8777-777777777777';

const rows = [
  {
    id: timeItemId,
    quantity: 90,
    description: 'Godkendt tid',
    source: { sourceId: timeId, timeEntryId: timeId },
  },
  {
    id: materialItemId,
    quantity: 2,
    description: 'Filter',
    source: {
      sourceId: movementId,
      stockMovementId: movementId,
      timeEntryId: timeId,
      timeEntryPartId: null,
    },
  },
  {
    id: saleId,
    saleLineId: saleId,
    quantity: 1,
    description: 'Filter (F-1)',
    source: { sourceId: saleId, saleLineId: saleId, offerId, stockMovementId: movementId },
  },
];

const taskItems = [
  { type: 'time', timeEntryId: timeId },
  { type: 'part', timeEntryId: timeId, partId, description: 'Filter', quantity: 2 },
];
const taskMatch = matchUninvoicedSources(rows, taskItems);
assert.deepEqual(taskMatch.map((row) => row.id).sort(), [materialItemId, timeItemId].sort());
assert.equal(selectInvoiceSources(rows, taskItems).complete, true);
assert.equal(selectInvoiceSources(rows, taskItems).matched.some((row) => row.id === saleId), false);

const submittedAndApproved = selectInvoiceSources(rows, [
  ...taskItems,
  { type: 'time', timeEntryId: submittedId },
]);
assert.equal(submittedAndApproved.complete, false);
assert.equal(submittedAndApproved.matched.length, 0);

const offerComplete = selectInvoiceSources(
  rows,
  [{ type: 'part', description: 'Filter', quantity: 1 }],
  { offerId }
);
assert.equal(offerComplete.complete, true);
assert.deepEqual(offerComplete.matched.map((row) => row.id), [saleId]);

const offerPartial = selectInvoiceSources(
  rows,
  [
    { type: 'service', description: 'Tilbudslinje', quantity: 1 },
    { type: 'part', description: 'Filter', quantity: 1 },
  ],
  { offerId }
);
assert.equal(offerPartial.complete, false);
assert.equal(offerPartial.matched.length, 0);

console.log('invoice source match requires every selected source and ignores unselected offer sales');
