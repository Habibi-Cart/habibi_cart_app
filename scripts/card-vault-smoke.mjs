import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { _electron as electron } from 'playwright-core';
const root=await mkdtemp(path.join(tmpdir(),'habibi-card-smoke-'));
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const development=process.argv.includes('--dev');
let app;
const errors=[];
async function launch(){
 app=await electron.launch({executablePath:path.resolve(development ? 'node_modules/electron/dist/electron.exe' : process.argv[2] || 'release/Habibi Cart-win32-x64/Habibi Cart.exe'),args:[...(development ? ['.'] : []),`--user-data-dir=${root}`],env});
 const p=await app.firstWindow();p.on('pageerror',e=>errors.push(e.message));await p.locator('h1').waitFor();await p.locator('nav').getByRole('button',{name:/Card Vault/}).click();return p;
}
try {
 let p=await launch();
 await p.getByRole('button',{name:'Add Card',exact:true}).click();
 await p.getByPlaceholder('e.g. Privacy #1 or Chase Sapphire').fill('Test Card');
 await p.getByLabel('Card Number',{exact:true}).fill('4111 1111 1111 1112');
 await p.getByRole('button',{name:/^(Add to Vault|Save Changes)$/}).click();await p.getByRole('alert').waitFor();
 assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage') || 'null')?.state.cards.length ?? 0),0);
 await p.getByLabel('CVV',{exact:true}).fill('07');
 await p.getByLabel('Card Number',{exact:true}).fill('4111 1111 1111 1111');
 await p.getByRole('button',{name:/^(Add to Vault|Save Changes)$/}).click();await p.getByRole('alert').waitFor();
 await p.getByLabel('CVV',{exact:true}).fill('007');
 await p.getByRole('button',{name:/^(Add to Vault|Save Changes)$/}).click();await p.getByText('Test Card',{exact:true}).waitFor();
 let state=await p.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage')).state);
 assert.equal(state.cards[0].last4,'1111');assert.ok(state.cards[0].encryptedCardNumber);assert.ok(state.cards[0].encryptedCardCvv);assert.ok(!JSON.stringify(state).includes('4111111111111111'));
 await app.close(); app=null;p=await launch();
 await p.getByTitle('Edit card',{exact:true}).click();
 assert.equal(await p.getByLabel('Card Number',{exact:true}).inputValue(),'');
 assert.equal(await p.getByLabel('CVV',{exact:true}).inputValue(),'');
 await p.getByRole('button',{name:'Show CVV',exact:true}).click();await p.waitForFunction(()=>document.getElementById('card-cvv')?.value==='007');
 await p.getByRole('button',{name:'Hide CVV',exact:true}).click();assert.equal(await p.getByLabel('CVV',{exact:true}).getAttribute('type'),'password');
 await p.getByRole('button',{name:'Reveal saved',exact:true}).click();
 await p.waitForFunction(()=>document.getElementById('vault-card-number')?.value==='4111111111111111');
 assert.equal(await p.getByLabel('Card Number',{exact:true}).getAttribute('type'),'text');
 await p.getByRole('button',{name:'Hide',exact:true}).click();assert.equal(await p.getByLabel('Card Number',{exact:true}).getAttribute('type'),'password');
 await p.getByRole('button',{name:/^(Add to Vault|Save Changes)$/}).click();await p.getByText('Test Card',{exact:true}).waitFor();
 await p.getByTitle('Edit card',{exact:true}).click();
 await p.getByPlaceholder('e.g. Privacy #1 or Chase Sapphire').fill('Renamed Card');
 await p.getByRole('button',{name:/^(Add to Vault|Save Changes)$/}).click();await p.getByText('Renamed Card',{exact:true}).waitFor();
 state=await p.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage')).state);assert.ok(state.cards[0].encryptedCardNumber);
 const beforeImport = state.cards[0];
 // Fictional card numbers. Both have the same last four and valid check digits.
 const firstNumber = '4111111111111111', secondNumber = '4000000000481111';
 const csv = [
   'Nickname,Cardholder Name,Card Type,Card Number,Exp Month,Exp Year',
   'Renamed Card,,Visa,4111 1111 1111 1111,8,28',
   `Renamed Card,,Visa,${secondNumber},08,2028`,
   `Updated fixture,,Visa,${firstNumber},09,2028`,
   `Another update,,Visa,${firstNumber},10,2028`,
   'Last-four reference,,Visa,1111,08,2028',
   `Renamed Card,,Visa,${secondNumber},08,2028`
 ].join('\n');
 await p.getByRole('button',{name:'Import',exact:true}).click();
 const cardImport = p.getByRole('dialog',{name:'Import Cards',exact:true});
 await cardImport.getByLabel('Import Cards file',{exact:true}).setInputFiles({name:'synthetic-cards.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
 await cardImport.getByText('1 ready to import',{exact:true}).waitFor();
 await cardImport.getByText('Duplicates skipped (2)',{exact:true}).click();
 await cardImport.getByText(/Use the import choice for row 3/).waitFor();
 assert.ok(!(await cardImport.innerText()).includes(firstNumber));
 assert.ok(!(await cardImport.innerText()).includes(secondNumber));
 const reviewChoice = row => cardImport.getByLabel(`Action for row ${row}`,{exact:true});
 assert.deepEqual(await reviewChoice(6).locator('option').allTextContents(),['Skip','Import separately']);
 await reviewChoice(4).selectOption('update'); await reviewChoice(5).selectOption('update');
 await cardImport.getByRole('button',{name:'Import 3 cards',exact:true}).click();
 await cardImport.getByRole('alert').getByText('Choose at most one update per saved card.',{exact:true}).waitFor();
 await reviewChoice(5).selectOption('skip'); await reviewChoice(6).selectOption('separate');
 await cardImport.getByRole('button',{name:'Import 3 cards',exact:true}).click();
 await cardImport.waitFor({state:'hidden'});
 state=await p.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage')).state);
 assert.equal(state.cards.length,3);
 const updated=state.cards.find(card=>card.id===beforeImport.id);
 assert.equal(updated.nickname,'Updated fixture'); assert.equal(updated.expirationMonth,'09');
 assert.equal(updated.encryptedCardNumber,beforeImport.encryptedCardNumber);
 assert.equal(updated.encryptedCardCvv,beforeImport.encryptedCardCvv);
 assert.ok(state.cards.find(card=>card.nickname==='Renamed Card')?.encryptedCardNumber);
 assert.equal(state.cards.find(card=>card.nickname==='Last-four reference')?.encryptedCardNumber,undefined);
 console.log('PASS: native card import compares full numbers, masks previews, skips exact repeats, and saves explicit review choices.');
 await p.getByRole('button',{name:'Add Card',exact:true}).click();await p.getByPlaceholder('e.g. Privacy #1 or Chase Sapphire').fill('Reference Only');await p.getByLabel('Card Number',{exact:true}).fill('9876');await p.getByRole('button',{name:/^(Add to Vault|Save Changes)$/}).click();await p.getByText('Reference Only',{exact:true}).waitFor();
 await p.getByRole('button',{name:'Add Card',exact:true}).click();await p.getByPlaceholder('e.g. Privacy #1 or Chase Sapphire').fill('Billed Card');
 await p.getByPlaceholder('Full name as printed on card').fill('Jane Payer');await p.getByLabel('Card Number',{exact:true}).fill('4111 1111 1111 1111');await p.getByLabel('CVV',{exact:true}).fill('123');
 await p.getByLabel('Add billing information').check();
 await p.getByLabel('Billing Street address',{exact:true}).fill('500 Broadway');await p.getByLabel('Billing Apartment / unit',{exact:true}).fill('Ste 101');
 await p.getByLabel('Billing City',{exact:true}).fill('New York');await p.getByLabel('Billing State',{exact:true}).selectOption('NY');await p.getByLabel('Billing Postal code',{exact:true}).fill('10012');
 if(process.env.SMOKE_SCREENSHOT)await p.getByRole('dialog').screenshot({path:process.env.SMOKE_SCREENSHOT});
 await p.getByRole('button',{name:'Add to Vault',exact:true}).click();await p.getByText('Billed Card',{exact:true}).waitFor({timeout:5000}).catch(async e=>{console.log('ALERT:',await p.getByRole('alert').allTextContents());throw e;});
 state=await p.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage')).state);
 const billed=state.cards.find(c=>c.nickname==='Billed Card');assert.ok(billed.encryptedCardCvv);assert.equal(billed.billing.address1,'500 Broadway');assert.equal(billed.billing.zip,'10012');assert.equal(billed.billing.state,'NY');
 await p.getByText('Billing saved').first().waitFor();
 await app.evaluate(({ipcMain}) => {
   ipcMain.removeHandler('cards:decryptCvv');
   let markStarted;
   globalThis.fixtureRevealStarted = new Promise(resolve => { markStarted = resolve; });
   ipcMain.handle('cards:decryptCvv', () => new Promise(resolve => {
     globalThis.finishFixtureReveal = () => resolve({ value: '007' });
     markStarted();
   }));
 });
 await p.getByPlaceholder('Search cards by nickname, brand, or last 4...').fill('Billed Card');
 await p.getByTitle('Edit card',{exact:true}).click();
 const edit = p.getByRole('dialog',{name:'Edit Payment Card',exact:true});
 await edit.getByRole('button',{name:'Show CVV',exact:true}).click();
 await app.evaluate(() => globalThis.fixtureRevealStarted);
 await edit.getByRole('button',{name:'Cancel',exact:true}).click();
 await p.getByRole('button',{name:'Add Card',exact:true}).click();
 const fresh = p.getByRole('dialog',{name:'Add Card to Vault',exact:true});
 await app.evaluate(() => { globalThis.finishFixtureReveal(); });
 await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
 assert.equal(await fresh.getByLabel('CVV',{exact:true}).inputValue(),'','Closing an editor invalidates its pending reveal.');
 console.log('PASS: a delayed CVV reveal cannot enter a value into a newly opened card editor.');
 await fresh.getByRole('button',{name:'Cancel',exact:true}).click();
 await p.evaluate(() => {
   const value = JSON.parse(localStorage.getItem('profileforge_storage'));
   value.state.cards = [
     { ...value.state.cards[0], id:'sort-a', nickname:'Zulu card', brand:'Visa', cardholderName:'Alex', last4:'9000', createdAt:'2026-11-01T12:00:00Z' },
     { ...value.state.cards[0], id:'sort-b', nickname:'Alpha card', brand:'Amex', cardholderName:'Blair', last4:'1000', createdAt:'2026-11-03T12:00:00Z' },
     { ...value.state.cards[0], id:'sort-c', nickname:'Middle card', brand:'Mastercard', cardholderName:'Casey', last4:'5000', createdAt:'2026-11-02T12:00:00Z' }
   ];
   localStorage.setItem('profileforge_storage', JSON.stringify(value));
 });
 await p.reload();
 await p.getByRole('region',{name:'Dashboard workspace',exact:true}).waitFor();
 await p.locator('nav').getByRole('button',{name:/Card Vault/}).click();
 const orderOfCards = () => p.locator('[data-card-flipped]').evaluateAll(cards => cards.map(card =>
   ['Zulu card','Alpha card','Middle card'].find(name => card.textContent.includes(name))));
 const sorting = p.getByRole('combobox',{name:'Sort cards',exact:true});
 await sorting.waitFor();
 assert.deepEqual(await orderOfCards(),['Alpha card','Middle card','Zulu card']);
 for (const [sort, expected] of [
   ['oldest',['Zulu card','Middle card','Alpha card']],
   ['type',['Alpha card','Middle card','Zulu card']],
   ['holder',['Zulu card','Alpha card','Middle card']],
   ['nickname',['Alpha card','Middle card','Zulu card']],
   ['last4',['Alpha card','Middle card','Zulu card']]
 ]) {
   await sorting.selectOption(sort);
   assert.deepEqual(await orderOfCards(),expected,sort);
 }
 await p.getByPlaceholder('Search cards by nickname, brand, or last 4...').fill('Middle');
 assert.deepEqual(await orderOfCards(),['Middle card']);
 console.log('PASS: Card Vault sorts by date, type, cardholder, nickname and last four; search keeps the chosen sort.');
 assert.deepEqual(errors,[]);console.log('PASS: valid full numbers and CVVs save encrypted, invalid input rejected, restart/reveal/hide works, metadata edits preserve numbers, reference-only cards work, and billing saves with the card.');
} catch(error) {
 console.log('PAGE ERRORS',errors);
 if(app) await (await app.firstWindow()).screenshot({path:path.resolve('build/card-sort-failure.png')});
 throw error;
} finally {
 if(app)await app.close();const resolved=await realpath(root),temp=await realpath(tmpdir());if(path.dirname(resolved)!==temp||!path.basename(resolved).startsWith('habibi-card-smoke-'))throw new Error('Invalid test cleanup path');await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
