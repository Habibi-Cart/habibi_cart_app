import { test } from 'node:test';
import assert from 'node:assert/strict';
import Papa from 'papaparse';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { ReviewSession } from '../src/reviewer/engine';
import { parseSource, serializeSource } from '../src/reviewer/formats';

const bytes = (text: string) => new TextEncoder().encode(text);
const decode = (data: Uint8Array) => new TextDecoder().decode(data);
const headers = [
  'Profile Name',
  'Email Address',
  'Shipping Phone',
  'Shipping Address',
  'Shipping Address 2',
  'Shipping City',
  'Shipping State',
  'Shipping Post Code',
  'Shipping Country',
  'Card Number',
  'CVV',
  'Unknown'
];
const row = [
  'Home',
  'USER@gmail.com',
  '2125550143',
  '123 Main Street',
  'Apartment 4B',
  'New York',
  'ny',
  '100011234',
  'US',
  '4111111111111111',
  '007',
  'retained'
];
const csv = (rows: string[][]) => Papa.unparse([headers, ...rows]);

test('CSV safe fixes preserve columns, unknown fields, record count, payment values and originals; all edits undo', async () => {
  const session = new ReviewSession(),
    content = csv([[...row.slice(0, 3), ' 123 Main Street ', ...row.slice(4)]]);
  assert.deepEqual(
    await session.importFiles([
      { name: 'profiles.csv', bytes: bytes(content) }
    ]),
    []
  );
  const original = JSON.stringify(session.sources[0].rows);
  await session.fix();
  const result = session.query().rows[0];
  assert.equal(result.values.address1, '123 Main St');
  assert.equal(result.values.phone, '(212) 555-0143');
  assert.equal(result.values.zip, '10001-1234');
  assert.equal(result.values.card, '••••1111');
  assert.equal(result.values.cvv, '•••');
  assert.equal(result.values.profileName, 'Home');
  assert.equal(JSON.stringify(session.sources[0].rows), original);
  const output = (await session.export('all'))[0];
  const parsed = Papa.parse<string[]>(decode(output.bytes)).data;
  assert.deepEqual(parsed[0], headers);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1][9], '4111111111111111');
  assert.equal(parsed[1][10], '007');
  assert.equal(parsed[1][11], 'retained');
  assert.ok(!JSON.stringify(session.info()).includes('4111111111111111'));
  assert.ok(!JSON.stringify(session.history).includes('007'));
  await session.undo();
  assert.equal(session.query().rows[0].changed, 0);
  assert.deepEqual(
    Papa.parse<string[]>(decode((await session.export('all'))[0].bytes)).data,
    Papa.parse<string[]>(content).data
  );
});

test('duplicate indexes recognize Gmail aliases, phone formatting, equivalent addresses, exact rows, and cross-file matches', async () => {
  const session = new ReviewSession();
  const variation = [...row];
  variation[0] = 'Other';
  variation[1] = 'u.ser+orders@GMAIL.com';
  variation[2] = '(212) 555-0143';
  variation[3] = '123 Main St.';
  variation[4] = 'Apt 4B';
  await session.importFiles([
    { name: 'one.csv', bytes: bytes(csv([row, row])) },
    { name: 'two.csv', bytes: bytes(csv([variation])) }
  ]);
  const rows = session.query({ size: 10 }).rows;
  assert.equal(rows.length, 3);
  assert.equal(session.info().summary.exact, 2);
  assert.equal(
    rows.find((value) => value.values.profileName === 'Other')?.confidence,
    'High Confidence Match'
  );
  assert.ok(rows.every((value) => value.duplicateFields.includes('address1')));
  assert.ok(rows.every((value) => value.duplicateFields.includes('email')));
  assert.ok(
    rows.every((value) =>
      value.issues.every(
        (issue) => issue.message !== 'Duplicate data is invalid'
      )
    )
  );
  const group = rows[0].groupId;
  assert.equal(session.query({ groupId: group }).count, 3);
  assert.equal((await session.export('all')).length, 2);
});

test('nested Stellar-style JSON preserves hierarchy, primitive types, metadata, unmapped fields, and secrets', async () => {
  const session = new ReviewSession();
  const document = {
    version: 4,
    metadata: { preserve: true },
    profiles: [
      {
        name: 'Stellar',
        email: 'user@example.com',
        shipping: {
          firstName: 'Mary',
          lastName: "O'Connor",
          phone: '2125550143',
          address1: '123 Main Street',
          city: 'New York',
          state: 'ny',
          zip: '10001',
          country: 'US'
        },
        payment: { cardNumber: '4111111111111111', cvv: '007' },
        flags: { enabled: false },
        count: 2
      }
    ]
  };
  await session.importFiles([
    { name: 'stellar.json', bytes: bytes(JSON.stringify(document, null, 2)) }
  ]);
  assert.equal(session.sources[0].mapping.address1, 'shipping/address1');
  await session.fix();
  const output = JSON.parse(decode((await session.export('all'))[0].bytes));
  assert.equal(output.profiles[0].shipping.address1, '123 Main St');
  assert.deepEqual(output.metadata, document.metadata);
  assert.equal(output.version, 4);
  assert.equal(output.profiles[0].flags.enabled, false);
  assert.equal(output.profiles[0].count, 2);
  assert.deepEqual(output.profiles[0].payment, document.profiles[0].payment);
  assert.ok(!JSON.stringify(session.query()).includes('4111111111111111'));
});

test('XLSX preserves sheets, rows, styles, formulas, number values, and applies only approved cells', async () => {
  const workbook = new ExcelJS.Workbook(),
    sheet = workbook.addWorksheet('Profiles'),
    metadata = workbook.addWorksheet('Metadata');
  sheet.addRow(headers);
  sheet.addRow(row);
  sheet.getCell('D2').font = { bold: true, color: { argb: 'FFFF0000' } };
  sheet.getCell('L2').value = 7;
  metadata.getCell('A1').value = { formula: '1+1', result: 2 };
  const session = new ReviewSession();
  await session.importFiles([
    {
      name: 'book.xlsx',
      bytes: new Uint8Array(await workbook.xlsx.writeBuffer())
    }
  ]);
  await session.fix();
  const outputs = await session.export('all');
  assert.equal(outputs.length, 1);
  const reloaded = new ExcelJS.Workbook();
  await reloaded.xlsx.load(outputs[0].bytes as any);
  assert.deepEqual(
    reloaded.worksheets.map((value) => value.name),
    ['Profiles', 'Metadata']
  );
  assert.equal(
    reloaded.getWorksheet('Profiles')!.getCell('D2').value,
    '123 Main St'
  );
  assert.equal(
    reloaded.getWorksheet('Profiles')!.getCell('D2').font.bold,
    true
  );
  assert.equal(reloaded.getWorksheet('Profiles')!.getCell('L2').value, 7);
  assert.equal(
    (reloaded.getWorksheet('Metadata')!.getCell('A1').value as any).formula,
    '1+1'
  );
  assert.equal(reloaded.getWorksheet('Profiles')!.rowCount, 2);
});

test('TXT delimiter/newline and NDJSON round trips preserve untouched values', async () => {
  const source = (
    await parseSource(
      'tab.txt',
      bytes(
        headers.join('\t') +
          '\r\n' +
          [...row.slice(0, 11), '=HYPERLINK("evil")'].join('\t') +
          '\r\n'
      ),
      'txt'
    )
  )[0];
  assert.equal(source.delimiter, '\t');
  const output = decode(
    await serializeSource(source, [{ index: 0, edits: {}, removed: false }])
  );
  assert.ok(output.includes('\r\n'));
  assert.ok(output.includes("=HYPERLINK"));
  assert.ok(output.includes("'=HYPERLINK"));
  const ndjson =
    '{"name":"one","email":"one@example.com"}\n{"name":"two","email":"two@example.com"}\n';
  const doc = (await parseSource('rows.txt', bytes(ndjson), 'jsonlines'))[0];
  assert.equal(doc.rows.length, 2);
  assert.equal(doc.format, 'ndjson');
  const lines = decode(
    await serializeSource(doc, [
      { index: 0, edits: { name: 'ONE' }, removed: false },
      { index: 1, edits: {}, removed: false }
    ])
  );
  assert.equal(JSON.parse(lines.split('\n')[0]).name, 'ONE');
  assert.equal(lines.split('\n').filter(Boolean).length, 2);
});

test('unrecognized columns support manual mappings; malformed files fail without losing prior imports', async () => {
  const session = new ReviewSession();
  await session.importFiles([
    {
      name: 'custom.csv',
      bytes: bytes('Title,Mail,Street\nOne,one@example.com,123 Main Street')
    }
  ]);
  await session.mapping(session.sources[0].id, {
    profileName: 'Title',
    email: 'Mail',
    address1: 'Street'
  });
  assert.equal(session.query().rows[0].values.profileName, 'One');
  assert.equal(session.query().rows[0].values.email, 'one@example.com');
  const errors = await session.importFiles([
    { name: 'bad.csv', bytes: bytes('A,A\n1,2') },
    { name: 'bad.json', bytes: bytes('{bad') }
  ]);
  assert.equal(errors.length, 2);
  assert.equal(session.info().summary.total, 1);
  await assert.rejects(
    session.mapping(session.sources[0].id, { email: 'Missing' }),
    /mapping/
  );
});

test('uncertain name corrections require approval; rejection, edits, field undo and merge undo work', async () => {
  const session = new ReviewSession(),
    rows = [row, row];
  await session.importFiles([{ name: 'dupes.csv', bytes: bytes(csv(rows)) }]);
  const originals = session.query().rows;
  await session.merge(originals.map((value) => value.id));
  assert.equal(session.info().summary.total, 1);
  await session.undo();
  assert.equal(session.info().summary.total, 2);
  const id = originals[0].id;
  await session.edit(id, 'Shipping City', 'Albany');
  const change = session.history.at(-1)!;
  await session.undo(undefined, change.id);
  assert.equal(
    session.query().rows.find((value) => value.id === id)!.values.city,
    'New York'
  );
  await assert.rejects(session.edit(id, 'CVV', '999'), /secrets/);
  await assert.rejects(
    session.edit(id, 'Card Number', '4111111111111111'),
    /secrets/
  );
  await session.edit(id, 'Profile Name', 'Different');
  await assert.rejects(
    session.merge(originals.map((value) => value.id)),
    /identical/
  );
  session.mark([id], true);
  assert.equal(
    session.query().rows.find((value) => value.id === id)!.reviewed,
    true
  );
});

test('large 10,000-row sessions retain every record, paginate, filter, export selected, ZIP, and report progress', async () => {
  const session = new ReviewSession();
  const rows = Array.from({ length: 10000 }, (_, index) => {
    const value = [...row];
    value[0] = `Profile ${index}`;
    value[1] = `user${index}@example.com`;
    return value;
  });
  let progress = 0;
  await session.importFiles(
    [{ name: 'large.csv', bytes: bytes(csv(rows)) }],
    () => progress++
  );
  assert.equal(session.info().summary.total, 10000);
  assert.ok(progress > 20);
  assert.equal(session.query({ page: 199, size: 50 }).rows.length, 50);
  await session.fix(undefined, () => progress++);
  assert.equal(session.info().summary.total, 10000);
  const chosen = session
    .query({ page: 1 })
    .rows.slice(0, 3)
    .map((value) => value.id);
  const selected = (await session.export('selected', chosen))[0];
  assert.equal(Papa.parse<string[]>(decode(selected.bytes)).data.length, 4);
  const archive = (await session.export('all', [], true))[0];
  const zip = await JSZip.loadAsync(archive.bytes);
  const content = await zip.file('large_reviewed.csv')!.async('string');
  assert.equal(Papa.parse<string[]>(content).data.length, 10001);
});

test('cancelled bulk fixes roll back edits and keep all original records', async () => {
  const session = new ReviewSession();
  await session.importFiles([
    {
      name: 'cancel.csv',
      bytes: bytes(csv(Array.from({ length: 300 }, () => row)))
    }
  ]);
  await assert.rejects(
    session.fix(undefined, (progress) => {
      if (progress.phase === 'Applying safe corrections')
        session.cancelled = true;
    }),
    /cancelled/
  );
  assert.equal(session.info().summary.total, 300);
  assert.equal(session.query().rows[0].changed, 0);
  assert.equal(session.history.length, 0);
});

test('manual mapping cannot reveal or auto-fix CVVs through another field, and name proposals can be rejected', async () => {
  const session = new ReviewSession();
  await session.importFiles([
    {
      name: 'privacy.csv',
      bytes: bytes('Profile Name,Person,Secret\nOne,jOHN,007')
    }
  ]);
  const source = session.sources[0];
  await session.mapping(source.id, {
    profileName: 'Profile Name',
    firstName: 'Person',
    cvv: 'Secret',
    email: 'Secret'
  });
  let result = session.query().rows[0];
  assert.equal(result.values.email, '•••');
  assert.ok(!JSON.stringify(result).includes('007'));
  const proposed = result.fixes.find((fix) => fix.field === 'Person')!;
  assert.ok(proposed.approvalRequired);
  session.reject(result.id, proposed.field);
  await session.fix();
  result = session.query().rows[0];
  assert.equal(result.values.firstName, 'jOHN');
  assert.ok(!result.fixes.some((fix) => fix.field === 'Person'));
  assert.ok(!JSON.stringify(session.history).includes('007'));
});

test('confirmed identical duplicates across files merge without dropping an original file; undo restores both', async () => {
  const session = new ReviewSession();
  await session.importFiles([
    { name: 'one.csv', bytes: bytes(csv([row])) },
    { name: 'two.csv', bytes: bytes(csv([row])) }
  ]);
  await session.merge(session.query().ids);
  assert.equal(session.info().summary.total, 1);
  const outputs = await session.export('all');
  assert.equal(outputs.length, 2);
  assert.equal(
    Papa.parse<string[]>(decode(outputs[1].bytes), { skipEmptyLines: true })
      .data.length,
    1
  );
  await session.undo();
  assert.equal(session.info().summary.total, 2);
});


test('Shikari header regression: 40 complete profiles map, score, fix and round trip without losing values', async () => {
  const columns = ['profile_name', 'email', 'phone_num', 'shipping_first_name', 'shipping_last_name',
    'shipping_street', 'shipping_street_2', 'shipping_city', 'shipping_state', 'shipping_zip_code',
    'shipping_country', 'billing_street', 'billing_street_2', 'billing_city', 'billing_state',
    'billing_zip_code', 'billing_country', 'cc_number', 'cc_exp_month', 'cc_exp_year', 'cc_cvv', 'custom'];
  const data = Array.from({length: 40}, (_, i) => [`Profile ${i}`, `person${i}@example.com`, '+12125550143',
    'Ada', 'Lovelace', '123 Main Street', '', 'New York', 'NY', '10001', 'US',
    '123 Main Street', '', 'New York', 'NY', '10001', 'US', '4111111111111111', '12', '2030', '007', '=original']);
  data[1][1] = 'broken-email';
  data[2][2] = '';
  const session = new ReviewSession();
  await session.importFiles([{ name: 'shikari.csv', bytes: bytes(Papa.unparse([columns, ...data])) }]);
  const mapping = session.sources[0].mapping;
  assert.equal(mapping.phone, 'phone_num');
  assert.equal(mapping.address1, 'shipping_street');
  assert.equal(mapping.address2, 'shipping_street_2');
  assert.equal(mapping.billingAddress1, 'billing_street');
  assert.equal(mapping.zip, 'shipping_zip_code');
  assert.equal(mapping.card, 'cc_number');
  assert.equal(mapping.expirationMonth, 'cc_exp_month');
  assert.equal(mapping.expirationYear, 'cc_exp_year');
  const rows = session.query({size: 100}).rows;
  assert.equal(rows.find(row => row.values.profileName === 'Profile 0')!.score, 100);
  assert.equal(rows.find(row => row.values.profileName === 'Profile 1')!.score, 80);
  assert.equal(rows.find(row => row.values.profileName === 'Profile 2')!.issues.filter(issue => issue.kind === 'empty').length, 1);
  assert.ok(rows.every(row => !row.scorePending));
  assert.ok(rows.every(row => !row.issues.some(issue => issue.field === 'shipping_street' && issue.kind === 'empty')));
  assert.ok(rows.every(row => row.duplicateFields.includes('billingAddress1')));
  const report = await session.fix();
  assert.equal(report!.processed, 40);
  assert.equal(report!.fixed, 40);
  const exported = Papa.parse<string[]>(decode((await session.export('all'))[0].bytes)).data;
  assert.deepEqual(exported[0], columns);
  assert.equal(exported.length, 41);
  for (let i = 0; i < data.length; i++) {
    for (const col of [2, 6, 12, 17, 18, 19, 20]) assert.equal(exported[i + 1][col], data[i][col]);
  }
  assert.ok(!JSON.stringify(session.info()).includes('4111111111111111'));
  assert.ok(!JSON.stringify(session.query()).includes('007'));
  await session.undo();
  assert.deepEqual(Papa.parse<string[]>(decode((await session.export('all'))[0].bytes)).data, [columns, ...data.map(record => record.map((value, index) => index === 21 ? "'" + value : value))]);
});

test('unresolved and ambiguous mappings do not incur deductions or bulk edits; resolving revalidates', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name: 'ambiguous.csv', bytes: bytes('profile_name,email,phone_num,Phone Number,shipping_street,shipping_city,shipping_state,shipping_zip_code\nOne,a@example.com,2125550143,2125550144,123 Main Street,New York,NY,10001')}]);
  assert.equal(session.sources[0].mapping.phone, undefined);
  assert.equal(session.query().rows[0].scorePending, true);
  assert.equal(session.query().rows[0].score, 100);
  assert.equal((await session.fix())!.fixed, 0);
  await session.mapping(session.sources[0].id, {...session.sources[0].mapping, phone: 'phone_num'});
  assert.equal(session.query().rows[0].scorePending, false);
  assert.equal(session.query().rows[0].values.phone, '2125550143');
});


test('identifier strings retain leading zeros, plus signs, long tokens and ZIP+4 across CSV and JSON', async () => {
  const values = {name: 'Strings', phone_num: '+442012345678', shipping_zip_code: '00123-0045',
    billing_zip_code: '00007', cc_number: '000000000000000000001234', cc_cvv: '007', payment_token: '000001234567890123456789'};
  for (const extension of ['csv', 'json']) {
    const content = extension === 'csv' ? Papa.unparse([values]) : JSON.stringify([values]);
    const session = new ReviewSession();
    await session.importFiles([{name: `strings.${extension}`, bytes: bytes(content)}]);
    for (const [column, value] of Object.entries(values)) assert.equal(session.sources[0].rows[0][column], value);
    const output = decode((await session.export('all'))[0].bytes);
    const exported = extension === 'csv' ? Papa.parse<Record<string, string>>(output, {header: true}).data[0] : JSON.parse(output)[0];
    assert.deepEqual(exported, values);
  }
});

test('numeric JSON identifiers use exact source lexemes and export as strings; unrelated numbers stay numeric', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name: 'numeric.json', bytes: bytes('[{"name":"Numeric","phone_num":2125550143,"shipping_zip_code":12345,"cc_number":1234567890123456789,"cc_cvv":7,"count":2,"custom":1234567890123456789}]')}]);
  const source = session.sources[0];
  assert.equal(source.rows[0].cc_number, '1234567890123456789');
  assert.equal(source.rows[0].phone_num, '2125550143');
  await session.mapping(source.id, {...source.mapping, billingPhone: 'custom'});
  assert.equal(source.rows[0].custom, '1234567890123456789');
  await session.edit(session.query().ids[0], 'shipping_zip_code', '00123');
  assert.equal(source.rows[0].count, 2);
  const output = JSON.parse(decode((await session.export('all'))[0].bytes))[0];
  assert.equal(output.cc_number, '1234567890123456789');
  assert.equal(output.shipping_zip_code, '00123');
  assert.equal(output.custom, '1234567890123456789');
  assert.equal(output.cc_cvv, '7');
  assert.equal(output.count, 2);
});

test('XLSX identifiers import and export as text, including zero-padded numeric ZIP and CVV cells', async () => {
  const workbook = new ExcelJS.Workbook(), sheet = workbook.addWorksheet('Profiles');
  sheet.addRow(['name', 'phone_num', 'shipping_zip_code', 'cc_number', 'cc_cvv', 'count']);
  sheet.addRow(['One', '+442012345678', 123, '000000000000000000001234', 7, 2]);
  sheet.getCell('C2').numFmt = '00000';
  sheet.getCell('E2').numFmt = '000';
  const session = new ReviewSession();
  await session.importFiles([{name: 'strings.xlsx', bytes: new Uint8Array(await workbook.xlsx.writeBuffer())}]);
  assert.equal(session.sources[0].rows[0].shipping_zip_code, '00123');
  assert.equal(session.sources[0].rows[0].cc_cvv, '007');
  await session.edit(session.query().ids[0], 'shipping_zip_code', '00009');
  const result = new ExcelJS.Workbook();
  await result.xlsx.load((await session.export('all'))[0].bytes as any);
  const output = result.getWorksheet('Profiles')!;
  assert.equal(output.getCell('C2').value, '00009');
  assert.equal(output.getCell('D2').value, '000000000000000000001234');
  assert.equal(output.getCell('E2').value, '007');
  assert.equal(output.getCell('F2').value, 2);
});

test('2.0 intentional shared classifications survive rescans and subsequent session imports without scoring penalties', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name:'household.csv', bytes:bytes(csv([row, row]))}]);
  const ids = session.query().ids;
  session.classify(ids, 'Intentional Shared Information');
  await session.scan();
  assert.equal(session.query({filter:'attention'}).count, 0);
  assert.equal(session.query().rows[0].classification, 'Intentional Shared Information');
  assert.equal(session.query().rows[0].score, 100);
  await session.importFiles([{name:'household-again.csv', bytes:bytes(csv([row]))}]);
  assert.ok(session.query().rows.every(record => record.reviewed));
  assert.equal(session.exportCheck().ready, true);
  assert.equal(session.info().summary.total, 3);
});

test('2.0 review queue prioritizes genuine missing fields, and compatibility distinguishes unresolved mappings', async () => {
  const session = new ReviewSession();
  const missing = [...row]; missing[1] = '';
  await session.importFiles([{name:'queue.csv', bytes:bytes(csv([row, missing]))}]);
  const queue = session.query({filter:'attention', sort:'priority'});
  assert.equal(queue.rows[0].values.email, '');
  const check = session.exportCheck();
  assert.equal(check.ready, false);
  assert.match(check.blockers.join(' '), /missing or invalid/);
  await session.edit(queue.rows[0].id, 'Email Address', 'correct@example.com');
  assert.equal(session.exportCheck().ready, true);
  const custom = new ReviewSession();
  await custom.importFiles([{name:'custom.csv', bytes:bytes('label,mail\nOne,one@example.com')}]);
  const record = custom.query().rows[0];
  assert.equal(record.scorePending, true);
  assert.ok(record.issues.filter(issue => issue.kind === 'mapping').every(issue => issue.deduction === 0 && issue.severity === 'warning'));
  assert.equal(custom.exportCheck().ready, false);
});

test('2.0 CSV injection protection preserves safe international phone strings and escapes executable cells', async () => {
  const session = new ReviewSession();
  const malicious = [...row]; malicious[2] = '+442012345678'; malicious[11] = '=HYPERLINK("example")';
  await session.importFiles([{name:'protected.csv', bytes:bytes(csv([malicious]))}]);
  const output = await session.export('all');
  const parsed = Papa.parse<Record<string,string>>(decode(output[0].bytes), {header:true}).data[0];
  assert.equal(parsed['Shipping Phone'], '+442012345678');
  assert.equal(parsed.Unknown, '\'=HYPERLINK("example")');
  assert.equal(parsed.CVV, '007');
  assert.ok(!JSON.stringify(session.info()).includes('4111111111111111'));
});

test('2.0 confirmed missing headers are actual errors and safe phone fixes preserve every digit', async () => {
  const session = new ReviewSession();
  const withCountry = [...row]; withCountry[2] = '12125550143';
  await session.importFiles([{name:'phone.csv', bytes:bytes(csv([withCountry]))}]);
  await session.fix();
  assert.equal(session.query().rows[0].values.phone!.replace(/\D/g,''), '12125550143');
  const mapping = {...session.sources[0].mapping}; delete mapping.email;
  await session.mapping(session.sources[0].id, mapping);
  assert.equal(session.query().rows[0].scorePending, false);
  assert.ok(session.query().rows[0].issues.some(issue => issue.severity === 'error' && issue.kind === 'empty'));
});

test('2.0 classifications can be undone and duplicate manager supports individual match fields', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name:'duplicates.csv',bytes:bytes(csv([row,row]))}]);
  session.classify(session.query().ids,'Intentional Shared Information');
  await session.scan();
  assert.equal(session.query({filter:'attention'}).count,0);
  await session.undo();
  assert.equal(session.query({filter:'attention'}).count,2);
  assert.equal(session.query({filter:'duplicates', duplicateField:'email'}).count,2);
  assert.equal(session.query({filter:'duplicates', duplicateField:'billingAddress1'}).count,0);
});

test('2.0 selected heterogeneous JSON exports retain each included object and account identifiers retain exact numeric lexemes', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name:'records.json',bytes:bytes('[{"name":"One","account_id":12345678901234567890123,"extra":"keep"},{"name":"Two","different":"keep"}]')}]);
  const first = session.query().rows.find(record => record.values.profileName === 'One')!;
  const exported = JSON.parse(decode((await session.export('selected',[first.id]))[0].bytes));
  assert.equal(exported[0].account_id,'12345678901234567890123');
  assert.equal(exported[0].extra,'keep');
  assert.equal(exported.length,1);
});

test('2.0 scientific notation identifiers are flagged without exposing their values in diagnostics', async () => {
  const session = new ReviewSession();
  const corrupt = [...row]; corrupt[9] = '4.111111111111111e15';
  await session.importFiles([{name:'scientific.csv',bytes:bytes(csv([corrupt]))}]);
  assert.equal(session.exportCheck().ready,false);
  assert.ok(session.query().rows[0].issues.some(issue => /scientific notation/.test(issue.message)));
  assert.ok(!JSON.stringify(session.info()).includes('4.111111111111111e15'));
});

test('2.0 per-template required fields distinguish optional omissions from confirmed errors', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name:'custom.json',bytes:bytes('{"label":"One","mail":"one@example.com"}')}]);
  const source = session.sources[0];
  await session.mapping(source.id,{profileName:'label',email:'mail'}, undefined, ['profileName','email']);
  const record = session.query().rows[0];
  assert.equal(record.scorePending,false);
  assert.equal(record.score,100);
  assert.equal(session.exportCheck().ready,true);
  assert.deepEqual(session.info().sources[0].required,['profileName','email']);
});

test('2.0 ambiguous optional aliases require confirmation and dangerous CSV headers cannot be exported', async () => {
  const session = new ReviewSession();
  const columns = [...headers, 'firstName', 'shipping_first_name'];
  await session.importFiles([{name:'ambiguous.csv',bytes:bytes(Papa.unparse([columns,[...row,'Ada','Ada']]))}]);
  assert.equal(session.query().rows[0].scorePending,true);
  assert.match(session.info().sources[0].warnings.join(' '),/Ambiguous/);
  await session.mapping(session.sources[0].id, {...session.sources[0].mapping,firstName:'firstName'});
  assert.equal(session.query().rows[0].scorePending,false);
  const unsafe = new ReviewSession();
  await unsafe.importFiles([{name:'unsafe.csv',bytes:bytes(Papa.unparse([[...headers,'=FORMULA'],[...row,'safe']]))}]);
  assert.equal(unsafe.exportCheck().ready,false);
  await assert.rejects(unsafe.export('all'), /header resembles/);
});

test('reviewer deletion excludes selected profiles from exports and undo restores corrected values', async () => {
  const session = new ReviewSession();
  const second = [...row]; second[0] = 'Second';
  await session.importFiles([{name:'delete.csv',bytes:bytes(csv([row,second]))}]);
  await session.fix();
  const id = session.query().rows.find(record => record.values.profileName === 'Home')!.id;
  const corrected = session.query({ids:[id]}).rows[0].values.address1;
  assert.equal(await session.deleteRecords([id]),1);
  assert.equal(session.info().summary.total,1);
  assert.equal(session.info().summary.removed,1);
  const exported = Papa.parse<Record<string,string>>(decode((await session.export('all'))[0].bytes),{header:true}).data;
  assert.equal(exported.length,1);
  assert.equal(exported[0]['Profile Name'],'Second');
  const change = session.history.at(-1)!;
  await session.undo(undefined,change.id);
  assert.equal(session.info().summary.total,2);
  assert.equal(session.query({ids:[id]}).rows[0].values.address1,corrected);
  await session.deleteRecords([id]);
  await session.restoreRecords([id]);
  assert.equal(session.query({ids:[id]}).rows[0].values.address1,corrected);
  assert.ok(!JSON.stringify(session.history).includes('4111111111111111'));
});

test('clearing releases reviewer data, decisions and history and permits a fresh import', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name:'clear.csv',bytes:bytes(csv([row,row]))}]);
  session.classify(session.query().ids,'Intentional Shared Information');
  await session.fix();
  session.clear();
  assert.equal(session.info().summary.total,0);
  assert.equal(session.info().sources.length,0);
  assert.equal(session.info().history.length,0);
  assert.equal(session.records.length,0);
  await assert.rejects(session.export('all'),/No profiles/);
  await session.importFiles([{name:'fresh.csv',bytes:bytes(csv([row,row]))}]);
  assert.equal(session.info().summary.total,2);
  assert.ok(session.query().rows.every(record => !record.reviewed));
});

test('deleting a single-object JSON profile permits exporting the remaining source files', async () => {
  const session = new ReviewSession();
  await session.importFiles([{name:'one.json',bytes:bytes('{"name":"One","email":"one@example.com"}')},{name:'keep.csv',bytes:bytes(csv([row]))}]);
  const id = session.query().rows.find(record => record.values.profileName === 'One')!.id;
  await session.deleteRecords([id]);
  const files = await session.export('all');
  assert.equal(files.length,1);
  assert.equal(files[0].name,'keep_reviewed.csv');
  await session.restoreRecords([id]);
  assert.equal((await session.export('all')).length,2);
});
