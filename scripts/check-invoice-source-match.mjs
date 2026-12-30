import assert from 'node:assert/strict';
import { matchUninvoicedSources, selectInvoiceSources } from '../src/utils/invoiceSourceMatch.ts';

const timeId = '11111111-1111-4111-8111-111111111111';
const submittedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const partId = '22222222-2222-4222-8222-222222222222';
const otherPartId = '23232323-2323-4232-8232-232323232323';
const movementId = '33333333-3333-4333-8333-333333333333';
const otherMovementId = '34343434-3434-4343-8343-343434343434';
const offerId = '44444444-4444-4444-8444-444444444444';
const saleId = '55555555-5555-4555-8555-555555555555';
const timeItemId = '66666666-6666-4666-8666-666666666666';
const materialItemId = '77777777-7777-4777-8777-777777777777';
const otherMaterialItemId = '78787878-7878-4787-8787-787878787878';
const inventoryPartId = '89898989-8989-4898-8898-898989898989';
const otherInventoryPartId = '90909090-9090-4090-8090-909090909090';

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
      inventoryPartId,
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
  { type: 'part', timeEntryId: timeId, partId, inventoryPartId, description: 'Filter', quantity: 2 },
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

const twoPartsOneReady = selectInvoiceSources(rows, [
  { type: 'time', timeEntryId: timeId },
  { type: 'part', timeEntryId: timeId, partId, inventoryPartId, description: 'Filter', quantity: 2 },
  { type: 'part', timeEntryId: timeId, partId: otherPartId, inventoryPartId: otherInventoryPartId, description: 'Olie', quantity: 1 },
]);
assert.equal(twoPartsOneReady.complete, false);
assert.equal(twoPartsOneReady.matched.length, 0);

const sharedPartSource = selectInvoiceSources(rows, [
  { type: 'part', timeEntryId: timeId, partId, inventoryPartId, description: 'Filter', quantity: 1 },
  { type: 'part', timeEntryId: timeId, partId: otherPartId, inventoryPartId, description: 'Filter', quantity: 2 },
]);
assert.equal(sharedPartSource.complete, true);
assert.deepEqual(sharedPartSource.matched.map((row) => row.id), [materialItemId]);

const groupedLotId = '35353535-3535-4353-8353-353535353535';
const groupedLotItemId = '79797979-7979-4797-8797-797979797979';
const oneLineTwoLots = selectInvoiceSources(
  [
    ...rows,
    {
      id: groupedLotItemId,
      quantity: 1,
      description: 'Filter',
      source: {
        sourceId: groupedLotId,
        stockMovementId: groupedLotId,
        timeEntryId: timeId,
        timeEntryPartId: null,
        inventoryPartId,
      },
    },
  ],
  [{ type: 'part', timeEntryId: timeId, partId, inventoryPartId, description: 'Filter', quantity: 3 }]
);
assert.equal(oneLineTwoLots.complete, true);
assert.deepEqual(oneLineTwoLots.matched.map((row) => row.id).sort(), [groupedLotItemId, materialItemId].sort());

const fallbackPartId = '24242424-2424-4242-8242-242424242424';
const otherFallbackPartId = '25252525-2525-4252-8252-252525252525';
const fallbackItemId = '71717171-7171-4171-8171-717171717171';
const otherFallbackItemId = '72727272-7272-4272-8272-727272727272';
const fallbackRows = [
  {
    id: fallbackItemId,
    quantity: 1,
    description: 'Filter',
    source: { sourceId: fallbackPartId, timeEntryPartId: fallbackPartId, timeEntryId: timeId },
  },
  {
    id: otherFallbackItemId,
    quantity: 2,
    description: 'Filter',
    source: { sourceId: otherFallbackPartId, timeEntryPartId: otherFallbackPartId, timeEntryId: timeId },
  },
];
const fallbackMatch = selectInvoiceSources(fallbackRows, [
  { type: 'part', timeEntryId: timeId, partId: fallbackPartId, inventoryPartId, description: 'Filter', quantity: 1 },
  { type: 'part', timeEntryId: timeId, partId: otherFallbackPartId, inventoryPartId, description: 'Filter', quantity: 2 },
]);
assert.equal(fallbackMatch.complete, true);
assert.deepEqual(fallbackMatch.matched.map((row) => row.id).sort(), [fallbackItemId, otherFallbackItemId].sort());

const twoPartsReady = selectInvoiceSources(
  [
    ...rows,
    {
      id: otherMaterialItemId,
      quantity: 1,
      description: 'Olie',
      source: {
        sourceId: otherMovementId,
        stockMovementId: otherMovementId,
        timeEntryId: timeId,
        timeEntryPartId: null,
        inventoryPartId: otherInventoryPartId,
      },
    },
  ],
  [
    { type: 'time', timeEntryId: timeId },
    { type: 'part', timeEntryId: timeId, partId, inventoryPartId, description: 'Filter', quantity: 2 },
    { type: 'part', timeEntryId: timeId, partId: otherPartId, inventoryPartId: otherInventoryPartId, description: 'Olie', quantity: 1 },
  ]
);
assert.equal(twoPartsReady.complete, true);
assert.deepEqual(
  twoPartsReady.matched.map((row) => row.id).sort(),
  [materialItemId, otherMaterialItemId, timeItemId].sort()
);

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
