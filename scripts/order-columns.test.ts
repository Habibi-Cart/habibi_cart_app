import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitOrderColumns, resizeOrderColumn, restoreOrderColumnLayouts, orderFixedWidth, orderColumnMinimums, orderDataColumns } from '../src/utils/order-columns';

test('column widths fit the available pane after legacy oversizing, drawer changes and repeated resizing', () => {
  for (const viewport of [280, 375, 460, 640, 1024, 1920, 3840]) {
    let widths = fitOrderColumns({ order: 2400, date: 600, retailer: 800, items: 2900, total: 1700 }, viewport);
    const check = () => {
      assert.equal(Object.values(widths).reduce((a,b)=>a+b,0) + orderFixedWidth, viewport);
      const minimums=orderColumnMinimums(viewport);
      for (const column of orderDataColumns) assert.ok(widths[column.id] >= minimums[column.id], column.id + ' remains usable');
    };
    check();
    for (const delta of [60, -20, 10000, -10000]) for (const column of orderDataColumns) {
      widths=resizeOrderColumn(widths,viewport,column.id,delta);check();
    }
  }
});
test('dragging trades space with neighbors without moving the fixed right columns', () => {
  const before=fitOrderColumns({},1000), after=resizeOrderColumn(before,1000,'order',40);
  assert.equal(after.order-before.order,40);
  assert.equal(Object.values(before).reduce((a,b)=>a+b,0),Object.values(after).reduce((a,b)=>a+b,0));
  assert.ok(after.date < before.date);
  assert.equal(after.total,before.total);
  const shrink=resizeOrderColumn(after,1000,'order',-20);
  assert.equal(shrink.order,after.order-20);assert.equal(shrink.date,after.date+20);
});

test('a large drag stops at its adjacent column instead of pulling several columns across the table', () => {
  const before = fitOrderColumns({}, 1000), minimums = orderColumnMinimums(1000);
  for (const column of orderDataColumns) {
    const index = orderDataColumns.indexOf(column), neighbor = orderDataColumns[index + 1] ?? orderDataColumns[index - 1];
    const after = resizeOrderColumn(before, 1000, column.id, 10000);
    assert.equal(after[neighbor.id], minimums[neighbor.id]);
    assert.equal(after[column.id] + after[neighbor.id], before[column.id] + before[neighbor.id]);
    for (const untouched of orderDataColumns.filter(item => item !== column && item !== neighbor)) assert.equal(after[untouched.id], before[untouched.id], untouched.id);
  }
});

test('refitting keeps every column usable and settles immediately on repeated measurements', () => {
  const preferences = { order: 600, date: 180, retailer: 240, items: 80, total: 160 };
  const small = fitOrderColumns(preferences, 640);
  assert.ok(small.order > orderColumnMinimums(640).order, 'A narrower pane does not squeeze Order to its minimum first');
  for (const viewport of [375, 440, 640, 1000, 1920]) {
    const fitted = fitOrderColumns(preferences, viewport);
    for (let repeat = 0; repeat < 20; repeat++) assert.deepEqual(fitOrderColumns(fitted, viewport), fitted);
  }
  assert.deepEqual(preferences, { order: 600, date: 180, retailer: 240, items: 80, total: 160 });
});

test('full-width and details-open preferences survive independently, including older saved layouts', () => {
  const full = { order: 600, date: 120, retailer: 110, items: 60, total: 100 };
  const details = { order: 140, date: 55, retailer: 70, items: 40, total: 75 };
  assert.deepEqual(restoreOrderColumnLayouts(JSON.stringify({ version: 3, layouts: { full, details } })), { full, details });
  const legacy = restoreOrderColumnLayouts(JSON.stringify({ version: 2, widths: full }));
  assert.deepEqual(legacy, { full, details: {} });
  legacy.details = details;
  assert.deepEqual(legacy.full, full, 'Changing the detail layout leaves the main table layout alone');
  assert.deepEqual(restoreOrderColumnLayouts('{broken'), { full: {}, details: {} });
  assert.deepEqual(restoreOrderColumnLayouts(JSON.stringify({ version: 3, layouts: { full: { order: 'bad', date: -4, retailer: 9000 }, details: { total: 91.8 } } })), { full: { date: 1, retailer: 4096 }, details: { total: 92 } });
});
