const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

require.extensions['.ts'] = (m, p) =>
  m._compile(
    ts.transpileModule(fs.readFileSync(p, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    p
  );

require.cache[path.resolve(__dirname, '../src/lib/googleAuth.ts')] = {
  exports: { getCurrentUser: () => null, getActiveGoogleAccountName: () => '' },
};

const { workbook } = require('./rowSyncFixture.cjs');
const { exportToSheets, importFromSheets } = require('../src/lib/googleSheets.ts');
const XLSX = require('xlsx');
let captured;
XLSX.writeFile = (wb) => {
  captured = wb;
};
const { exportToExcel, importFromExcel } = require('../src/utils/excelUtils.ts');
const { EMPTY_TEMPLE_INFO, EMPTY_MASTER_OPTIONS } = require('../src/data/initialData.ts');
const {
  NENSHI_HEADERS,
  parsePositiveInt,
  parseNenshiVisitFlag,
  setNenshiParticipation,
  updateNenshiAssignment,
  numberUnassignedNenshi,
  resetNenshiNumbers,
  getHouseholdVisitPoint,
  getNenshiRouteSegments,
  buildMapNumberList,
} = require('../src/utils/nenshiVisitAssignment.ts');

const temples = [
  { ...EMPTY_TEMPLE_INFO, id: 'temple-main', isMain: true, name: '本寺' },
];

const sampleHouseholds = [
  {
    id: 'DK-00001',
    templeId: 'temple-main',
    familyHead: '山田 太郎',
    address: '東京都港区芝公園1-1-1',
    tanagyoAddress: '東京都港区赤坂2-2-2',
    latitude: 35.675123,
    longitude: 139.736456,
    tanagyoMonthlyVisit: true,
    nenshiMonthlyVisit: true,
    nenshiMapNumber: 1,
    nenshiVisitOrder: 2,
    familyMembers: [],
  },
  {
    id: 'DK-00002',
    templeId: 'temple-main',
    familyHead: '鈴木 花子',
    address: '東京都港区麻布3-3-3',
    tanagyoMonthlyVisit: false,
    nenshiMonthlyVisit: true,
    nenshiMapNumber: 5,
    nenshiVisitOrder: 1,
    familyMembers: [],
  },
  {
    id: 'DK-00003',
    templeId: 'temple-main',
    familyHead: '佐藤 次郎',
    address: '東京都港区三田4-4-4',
    tanagyoMonthlyVisit: false,
    nenshiMonthlyVisit: false,
    familyMembers: [],
  },
];

function stripColumns(rows, names) {
  const indexes = rows[0]
    .map((v, i) => (names.includes(v) ? i : -1))
    .filter((i) => i >= 0)
    .reverse();
  for (const r of rows) {
    for (const i of indexes) r.splice(i, 1);
  }
}

test('nenshi assignment helpers enforce numeric map/order, preserve coordinates and tanagyo fields', () => {
  assert.equal(parsePositiveInt('3'), 3);
  assert.equal(parsePositiveInt(0), undefined);
  assert.equal(parsePositiveInt('abc'), undefined);
  assert.equal(parseNenshiVisitFlag('対象'), true);
  assert.equal(parseNenshiVisitFlag('未対象'), false);

  const toggledOff = setNenshiParticipation(sampleHouseholds[0], false);
  assert.equal(toggledOff.nenshiMonthlyVisit, false);
  assert.equal(toggledOff.nenshiMapNumber, undefined);
  assert.equal(toggledOff.nenshiVisitOrder, undefined);
  assert.equal(toggledOff.latitude, 35.675123);
  assert.equal(toggledOff.tanagyoMonthlyVisit, true);

  const movedMap = updateNenshiAssignment(sampleHouseholds[0], { nenshiMapNumber: 2 });
  assert.equal(movedMap.nenshiMapNumber, 2);
  assert.equal(movedMap.nenshiVisitOrder, undefined);

  const movedPin = updateNenshiAssignment(sampleHouseholds[0], { latitude: 35.7, longitude: 139.8 });
  assert.equal(movedPin.nenshiMapNumber, 1);
  assert.equal(movedPin.nenshiVisitOrder, 2);

  let rows = [
    { ...sampleHouseholds[0], nenshiVisitOrder: 1 },
    { ...sampleHouseholds[1], nenshiMapNumber: 1, nenshiVisitOrder: undefined },
  ];
  const ids = new Set(['DK-00001', 'DK-00002']);
  rows = numberUnassignedNenshi(rows, ids, 'DK-00002');
  assert.equal(rows[1].nenshiVisitOrder, 2);
  rows = resetNenshiNumbers(rows, ids);
  assert.deepEqual(
    rows.map((r) => r.nenshiVisitOrder),
    [undefined, undefined]
  );

  assert.deepEqual(buildMapNumberList(sampleHouseholds), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildMapNumberList(sampleHouseholds, [7]), [1, 2, 3, 4, 5, 6, 7]);
});

test('route point resolution prioritizes lat/lng then tanagyoAddress then address and splits >10 stops', () => {
  assert.equal(getHouseholdVisitPoint(sampleHouseholds[0]), '35.675123,139.736456');
  assert.equal(
    getHouseholdVisitPoint({ address: '住所A', tanagyoAddress: '棚経住所B' }),
    '棚経住所B'
  );
  assert.equal(getHouseholdVisitPoint({ address: '住所A' }), '住所A');

  const twelveStops = Array.from({ length: 12 }, (_, i) => ({
    familyHead: `檀家${i + 1}`,
    address: `東京都港区${i + 1}-1`,
  }));
  const segments = getNenshiRouteSegments(twelveStops);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].label, '1〜10件目');
  assert.equal(segments[1].label, '10〜12件目');
});

test('Google Sheets round trip and legacy schema atomic extension preserve numeric nenshi fields', async () => {
  const mock = workbook();
  const oldFetch = global.fetch;
  global.fetch = mock.fetch;
  try {
    await exportToSheets(
      'token',
      'test-sheet',
      temples[0],
      sampleHouseholds,
      [],
      [],
      [],
      EMPTY_MASTER_OPTIONS,
      undefined,
      [],
      temples,
      { deletedRecords: [] }
    );
    const read1 = await importFromSheets('token', 'test-sheet', {
      requireCompleteSchema: true,
      readOnly: true,
    });
    const h1 = read1.households.find((x) => x.id === 'DK-00001');
    const h2 = read1.households.find((x) => x.id === 'DK-00002');
    const h3 = read1.households.find((x) => x.id === 'DK-00003');
    assert.equal(h1.nenshiMonthlyVisit, true);
    assert.equal(h1.nenshiMapNumber, 1);
    assert.equal(h1.nenshiVisitOrder, 2);
    assert.equal(h2.nenshiMapNumber, 5);
    assert.equal(h2.nenshiVisitOrder, 1);
    assert.equal(h3.nenshiMonthlyVisit, false);
    assert.equal(h3.nenshiMapNumber, undefined);

    // Strip the 3 new tail columns to simulate legacy spreadsheet and verify atomic upgrade
    const hhSheet = mock.sheets.get('檀家名簿');
    stripColumns(hhSheet.rows, [...NENSHI_HEADERS]);
    const legacyRead = await importFromSheets('token', 'test-sheet', {
      requireCompleteSchema: true,
      readOnly: true,
    });
    assert.equal(legacyRead.households.find((x) => x.id === 'DK-00001').nenshiMonthlyVisit, false);

    await exportToSheets(
      'token',
      'test-sheet',
      temples[0],
      sampleHouseholds,
      [],
      [],
      [],
      EMPTY_MASTER_OPTIONS,
      undefined,
      [],
      temples,
      { deletedRecords: [] }
    );
    const upgradedRead = await importFromSheets('token', 'test-sheet', {
      requireCompleteSchema: true,
      readOnly: true,
    });
    assert.equal(upgradedRead.households.find((x) => x.id === 'DK-00001').nenshiMapNumber, 1);
    assert.equal(upgradedRead.households.find((x) => x.id === 'DK-00002').nenshiMapNumber, 5);
  } finally {
    global.fetch = oldFetch;
  }
});

test('Excel round trip preserves numeric nenshi fields', async () => {
  exportToExcel(
    temples[0],
    sampleHouseholds,
    [],
    [],
    [],
    EMPTY_MASTER_OPTIONS,
    undefined,
    [],
    temples
  );
  const imported = await importFromExcel({
    arrayBuffer: async () => XLSX.write(captured, { type: 'buffer', bookType: 'xlsx' }),
  });
  const h1 = imported.households.find((x) => x.id === 'DK-00001');
  const h2 = imported.households.find((x) => x.id === 'DK-00002');
  assert.equal(h1.nenshiMonthlyVisit, true);
  assert.equal(h1.nenshiMapNumber, 1);
  assert.equal(h1.nenshiVisitOrder, 2);
  assert.equal(h2.nenshiMapNumber, 5);
  assert.equal(h2.nenshiVisitOrder, 1);
});
