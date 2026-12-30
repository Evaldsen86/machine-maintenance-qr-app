import assert from 'node:assert/strict';
import { matchUninvoicedSources } from '../src/utils/invoiceSourceMatch.ts';

const timeId = '11111111-1111-4111-8111-111111111111';
const partId = '22222222-2222-4222-8222-222222222222';
const movementId = '33333333-3333-4333-8333-333333333333';
const offerId = '44444444-4444-4444-8444-444444444444';
const saleId = '55555555-5555-4555-8555-555555555555';
const timeItemId = '66666666-6666-4666-8666-666666666666';
const materialItemId = '77777777-7777-4777-8777-777777777777';

const rows = [
  {
    id: timeItemId,
    source: { sourceId: timeId, timeEntryId: timeId },
  },
  {
    id: materialItemId,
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
    source: { sourceId: saleId, saleLineId: saleId, offerId, stockMovementId: movementId },
  },
];

const taskItems = [
  { timeEntryId: timeId },
  { timeEntryId: timeId, partId },
];
const taskMatch = matchUninvoicedSources(rows, taskItems);
assert.deepEqual(taskMatch.map((row) => row.id).sort(), [materialItemId, timeItemId].sort());

const partOnlyWithoutTime = matchUninvoicedSources(rows, [{ partId }]);
assert.equal(partOnlyWithoutTime.length, 0);

const offerMatch = matchUninvoicedSources(
  rows,
  [{ description: 'Tilbudslinje' }],
  [offerId]
);
assert.deepEqual(offerMatch.map((row) => row.id), [saleId]);

const offerWithoutSource = matchUninvoicedSources(rows, [{ description: 'Tilbudslinje' }]);
assert.equal(offerWithoutSource.length, 0);

console.log('invoice source match includes inventory parts and offer sales');
