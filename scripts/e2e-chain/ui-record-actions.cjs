'use strict';

// Follow the same selection and toolbar controls used by a person in the UI.
// Detail subtables can still have their own row buttons.
async function recordButton(page, row, name) {
  await row.waitFor({ state: 'visible' });
  const journal = row.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," business-journal ") or contains(concat(" ",normalize-space(@class)," ")," journal-card ")][1]');
  if (await journal.count()) {
    const cell = row.locator('td').filter({
      hasNot: page.locator('button,input,textarea,select,a,label,[role="button"],[role="checkbox"]'),
    }).first();
    await cell.click();
    return journal.locator('.journal-toolbar').first().getByRole('button', { name, exact: typeof name === 'string' });
  }
  return row.getByRole('button', { name, exact: typeof name === 'string' });
}

async function clickRecordAction(page, row, name) {
  const button = await recordButton(page, row, name);
  await button.click();
}

async function openRecord(page, row) {
  const button = await recordButton(page, row, '查看详情');
  await button.click();
}

module.exports = { recordButton, clickRecordAction, openRecord };
