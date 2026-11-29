export async function setOrderFilters(main, values) {
  await main.getByRole('button', { name: 'Filters', exact: true }).click();
  const menu = main.getByRole('group', { name: 'Order filters', exact: true });
  for (const [key, label] of [['status', 'Order status filter'], ['retailer', 'Retailer filter'], ['source', 'Source check']]) {
    if (values[key] !== undefined) await menu.getByRole('combobox', { name: label, exact: true }).selectOption(values[key]);
  }
  await menu.getByRole('button', { name: 'Done', exact: true }).click();
}

export async function setOrderDates(main, label, from, to = from) {
  await main.getByRole('button', { name: /^Order date range,/ }).click();
  const menu = main.getByRole('group', { name: 'Order date presets', exact: true });
  await menu.getByRole('button', { name: label, exact: true }).click();
  if (label === 'Custom dates') {
    await menu.getByLabel('Report start date', { exact: true }).fill(from);
    await menu.getByLabel('Report end date', { exact: true }).fill(to);
    await menu.getByRole('button', { name: 'Apply dates', exact: true }).click();
  }
  await menu.waitFor({ state: 'hidden' });
}
