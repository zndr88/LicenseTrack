import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

// Mock browser APIs used by the download side effect — must come before the import
const mockClick = vi.fn()
const mockAnchor = { href: '', download: '', click: mockClick, remove: vi.fn() }
vi.spyOn(document, 'createElement').mockImplementation((tag) => {
  if (tag === 'a') return mockAnchor
  return document.createElement.wrappedMethod?.(tag) ?? {}
})
vi.spyOn(document.body, 'appendChild').mockImplementation(() => {})
URL.createObjectURL = vi.fn().mockReturnValue('blob:mock')
URL.revokeObjectURL = vi.fn()

import { exportFilteredCsv } from '../components/pages/LicensesPage.jsx'
import { STABLE_EXPORT_FIELD_NAMES } from '../components/pages/licenses/exportFilteredCsv.js'
import { parseTypedNumber } from '../utils/formatting.js'

const EXPECTED_STABLE_EXPORT_FIELD_NAMES = {
  recordId: 'license_record_id',
  licenseRef: 'license_ref',
  externalRef: 'external_ref',
  publisher: 'publisher_name',
  description: 'software_description',
  contractNumber: 'contract_number',
  poNumber: 'po_number',
  poLineNumber: 'po_line',
  procurementReference: 'procurement_reference',
  invoiceNumber: 'invoice_number',
  contactEmail: 'contact_email',
  supplier: 'supplier',
  costCentre: 'cost_centre',
  budgetOwnerEmail: 'budget_owner_email',
  secondaryContacts: 'secondary_contacts',
  licenseType: 'license_type',
  lifecycleStatus: 'lifecycle_status',
  licenseMetric: 'license_metric',
  metricDescription: 'metric_description',
  quantity: 'quantity',
  effectiveQuantity: 'effective_quantity',
  quantityPerUnit: 'quantity_per_unit',
  skuCode: 'sku_code',
  unitPrice: 'unit_price',
  calcTotal: 'line_total',
  poTotalOverride: 'po_total_manual',
  totalPoPrice: 'total_po_value',
  currency: 'currency',
  notes: 'notes',
  startDate: 'start_date',
  endDate: 'end_date',
  noticeDate: 'notice_date',
  requestDate: 'request_date',
  purchaseDate: 'purchase_date',
  portalUrl: 'portal_url',
  isRenewable: 'is_renewable',
  typeDescription: 'type_description',
  maintenanceCoverage: 'maintenance_coverage',
  maintenanceStartDate: 'maintenance_start_date',
  maintenanceEndDate: 'maintenance_end_date',
  maintenanceCost: 'maintenance_cost',
  parentLicenseRefs: 'parent_license_refs',
  maintenancePricingBasis: 'maintenance_pricing_basis',
  maintenanceQuantity: 'maintenance_quantity',
  maintenanceUnitPrice: 'maintenance_unit_price',
}

const makeRow = (overrides = {}) => ({
  id: 1,
  publisherName: 'Acme',
  softwareDescription: 'Widget Pro',
  contractNumber: 'C-001',
  poNumber: 'PO-001',
  costCentre: 'IT',
  supplier: 'Vendor Inc',
  licenseType: 'subscription',
  licenseMetric: 'per_user',
  quantity: '5',
  effectiveQuantity: '25',
  quantityPerUnit: '5',
  unitPrice: '100',
  currency: 'EUR',
  startDate: '2024-01-01',
  endDate: '2025-01-01',
  skuCode: 'SKU-123',
  totalPoPrice: '500',
  documentCount: 2,
  expiration: { status: 'active', label: '200d' },
  completeness: { percentage: 80, isComplete: false, isExempt: false },
  licenseRef: null,
  externalRef: null,
  ...overrides,
})

let capturedCsvContent = ''
const OriginalBlob = global.Blob
beforeEach(() => {
  global.Blob = class MockBlob {
    constructor(parts) { capturedCsvContent = parts[0] }
  }
})
afterEach(() => {
  global.Blob = OriginalBlob
  capturedCsvContent = ''
})

function csvLines() {
  return capturedCsvContent.replace(/^\ufeff/, '').split(/\r?\n/)
}

// Splits one CSV line on commas outside double quotes.
function parseCsvLine(line) {
  const cells = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quoted && char === '"' && line[i + 1] === '"') { cell += '"'; i += 1 }
    else if (char === '"') quoted = !quoted
    else if (char === ',' && !quoted) { cells.push(cell); cell = '' }
    else cell += char
  }
  cells.push(cell)
  return cells
}

describe('exportFilteredCsv', () => {
  it('keeps the established stable export headers', () => {
    expect(STABLE_EXPORT_FIELD_NAMES).toEqual(EXPECTED_STABLE_EXPORT_FIELD_NAMES)
  })

  it('exports every invoice number when a license has multiple invoices', () => {
    const row = { ...makeRow(), invoiceNumber: 'INV-1', invoiceNumbers: ['INV-1', 'INV-2'] };

    exportFilteredCsv([row], [{ key: 'invoiceNumber', label: 'Invoice Number' }], 'en-US', 'EUR', [row], new Map());

    expect(csvLines()[1]).toBe('"LT-INVOICES:[""INV-1"",""INV-2""]"');
  });
  it('exports secondary contacts as a semicolon-joined cell under a stable header', () => {
    const row = { ...makeRow(), secondaryContacts: ['legal@acme.com', 'finance@acme.com'] };

    exportFilteredCsv([row], [{ key: 'secondaryContacts', label: 'Secondary Contacts' }], 'en-US', 'EUR', [row], new Map());

    expect(csvLines()[0]).toBe('secondary_contacts');
    expect(csvLines()[1]).toBe('legal@acme.com; finance@acme.com');
  });
  it('exports an empty secondary-contacts cell when there are none', () => {
    exportFilteredCsv([makeRow()], [{ key: 'secondaryContacts', label: 'Secondary Contacts' }], 'en-US', 'EUR', [makeRow()], new Map());

    expect(csvLines()[1]).toBe('');
  });
  it('emits an Excel-friendly UTF-8 BOM and CRLF row endings', () => {
    const cols = [{ key: 'publisher', label: 'Publisher' }]

    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map())

    expect(capturedCsvContent.startsWith('\ufeff')).toBe(true)
    expect(capturedCsvContent).toContain('\r\n')
  })

  it('exports the immutable license row identifier with its canonical header', () => {
    const row = makeRow({ id: 42 })
    const cols = [{ key: 'recordId', label: 'License Record ID' }]

    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())

    const lines = csvLines()
    expect(lines[0]).toBe('license_record_id')
    expect(lines[1]).toBe('42')
  })

  it('produces correct header row from column definitions', () => {
    const cols = [
      { key: 'publisher', label: 'Publisher' },
      { key: 'description', label: 'Description' },
    ]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map())
    const lines = csvLines()
    expect(lines[0]).toBe('publisher_name,software_description')
  })

  it('exports request/purchase date columns with importable snake_case headers', () => {
    const cols = [
      { key: 'requestDate', label: 'Request Date' },
      { key: 'purchaseDate', label: 'Purchase Date' },
    ]
    const row = makeRow({ requestDate: '2026-01-15T00:00:00Z', purchaseDate: '2026-02-20T00:00:00Z' })
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[0]).toBe('request_date,purchase_date')
  })

  it('exports computed total PO value under the ignored total_po_value header', () => {
    const row = makeRow({ quantity: '5', unitPrice: '100', totalPoPrice: '999' })
    const cols = [{ key: 'totalPoPrice', label: 'Total PO Value' }]

    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())

    const lines = csvLines()
    expect(lines[0]).toBe('total_po_value')
    expect(lines[1]).toBe('500')
  })

  it('exports Line Total as quantity x unit price under the line_total header', () => {
    const row = makeRow({ quantity: '4', unitPrice: '25', totalPoPrice: '9999' })

    exportFilteredCsv([row], [{ key: 'calcTotal', label: 'Line Total' }], 'en-US', 'EUR', [row], new Map())

    const lines = csvLines()
    expect(lines[0]).toBe('line_total')
    expect(lines[1]).toBe('100')
  })

  it('exports Line Total without floating-point noise', () => {
    const row = makeRow({ quantity: '3', unitPrice: '0.1' })

    exportFilteredCsv([row], [{ key: 'calcTotal', label: 'Line Total' }], 'en-US', 'EUR', [row], new Map())

    expect(csvLines()[1]).toBe('0.3')
  })

  it('exports line, manual PO, maintenance pricing, and covered-license fields', () => {
    const firstParent = makeRow({ id: 10, licenseRef: 'LT-2026-00010', licenseType: 'perpetual' })
    const secondParent = makeRow({ id: 11, licenseRef: 'LT-2026-00011', licenseType: 'perpetual' })
    const maintenance = makeRow({
      id: 12,
      licenseType: 'maintenance',
      quantity: '5',
      unitPrice: '19.10',
      totalPoPrice: '9999',
      poTotalOverride: '1000.00',
      maintenanceParentIds: [10, 11],
      maintenancePricingBasis: 'per_unit',
      maintenanceQuantity: '5',
      maintenanceUnitPrice: '19.10',
    })
    const cols = [
      { key: 'calcTotal', label: 'Line Total' },
      { key: 'poTotalOverride', label: 'Manual PO Total' },
      { key: 'parentLicenseRefs', label: 'Covered License(s)' },
      { key: 'maintenancePricingBasis', label: 'Maintenance Pricing' },
      { key: 'maintenanceQuantity', label: 'Maintenance Qty' },
      { key: 'maintenanceUnitPrice', label: 'Maintenance Unit Price' },
    ]

    exportFilteredCsv(
      [maintenance],
      cols,
      'en-US',
      'EUR',
      [firstParent, secondParent, maintenance],
      new Map(),
    )

    expect(csvLines()[0]).toBe('line_total,po_total_manual,parent_license_refs,maintenance_pricing_basis,maintenance_quantity,maintenance_unit_price')
    expect(csvLines()[1]).toBe('95.5,1000.00,LT-2026-00010; LT-2026-00011,per_unit,5,19.10')
  })

  it('uses normalized procurement identity for Current View totals', () => {
    const first = makeRow({ id: 1, poNumber: 'PO-123', currency: 'EUR', quantity: '1', unitPrice: '100' })
    const second = makeRow({ id: 2, poNumber: ' po-123 ', currency: ' eur ', quantity: '2', unitPrice: '100' })

    exportFilteredCsv([first], [{ key: 'totalPoPrice', label: 'Total PO Value' }], 'en-US', 'EUR', [first, second], new Map())

    expect(csvLines()[1]).toBe('300')
  })

  it('exports native effective quantity fields with importable headers', () => {
    const row = makeRow({ quantity: '7', effectiveQuantity: '35', quantityPerUnit: '5' })
    const cols = [
      { key: 'quantity', label: 'Purchase Quantity' },
      { key: 'effectiveQuantity', label: 'Effective Quantity' },
      { key: 'quantityPerUnit', label: 'Quantity per Unit' },
    ]

    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())

    const lines = csvLines()
    expect(lines[0]).toBe('quantity,effective_quantity,quantity_per_unit')
    expect(lines[1]).toBe('7,35,5')
  })

  it('maps publisher and description fields to correct cells', () => {
    const cols = [
      { key: 'publisher', label: 'Publisher' },
      { key: 'description', label: 'Description' },
    ]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('Acme,Widget Pro')
  })

  it('calcTotal is empty string when quantity or unitPrice is missing', () => {
    const row = makeRow({ quantity: null, unitPrice: null })
    const cols = [{ key: 'calcTotal', label: 'Line Total' }]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('')
  })

  it('calcTotal is quantity × unitPrice when both are numeric', () => {
    const row = makeRow({ quantity: '5', unitPrice: '100' })
    const cols = [{ key: 'calcTotal', label: 'Line Total' }]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('500')
  })

  it.each([
    ['0', '100', '0'],
    ['5', '0', '0'],
  ])('preserves calculated totals for quantity %s and unit price %s', (quantity, unitPrice, expected) => {
    const row = makeRow({ quantity, unitPrice })
    const cols = [{ key: 'calcTotal', label: 'Line Total' }]

    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())

    expect(csvLines()[1]).toBe(expected)
  })

  it('preserves zero calculated totals in localized exports', () => {
    const row = makeRow({ quantity: '5', unitPrice: '0' })
    const cols = [{ key: 'calcTotal', label: 'Line Total' }]

    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map(), {
      localized: true,
      userSettings: { numberFormatLocale: 'nl-BE' },
    })

    expect(csvLines()[1]).toBe('"0,00"')
  })

  it('wraps values containing commas in double quotes', () => {
    const row = makeRow({ softwareDescription: 'Widget, Pro Edition' })
    const cols = [{ key: 'description', label: 'Description' }]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('"Widget, Pro Edition"')
  })

  it('escapes double quotes within values', () => {
    const row = makeRow({ softwareDescription: 'Say "hello"' })
    const cols = [{ key: 'description', label: 'Description' }]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('"Say ""hello"""')
  })

  it('prefixes spreadsheet formula values before export', () => {
    const row = makeRow({ softwareDescription: '=HYPERLINK("http://example.test")' })
    const cols = [{ key: 'description', label: 'Description' }]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('"\'=HYPERLINK(""http://example.test"")"')
  })

  it('startDate and endDate export as ISO YYYY-MM-DD in canonical mode', () => {
    const cols = [
      { key: 'startDate', label: 'Start Date' },
      { key: 'endDate', label: 'End Date' },
    ]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map())
    const lines = csvLines()
    expect(lines[0]).toBe('start_date,end_date')
    expect(lines[1]).toBe('2024-01-01,2025-01-01')
  })

  it('startDate and endDate use user date format in localized mode', () => {
    const cols = [
      { key: 'startDate', label: 'Start Date' },
      { key: 'endDate', label: 'End Date' },
    ]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map(), {
      localized: true,
      userSettings: { dateFormat: 'DD/MM/YYYY' },
    })
    const lines = csvLines()
    expect(lines[1]).toBe('01/01/2024,01/01/2025')
  })

  it('unitPrice exports as canonical decimal in canonical mode', () => {
    const cols = [{ key: 'unitPrice', label: 'Unit Price' }]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('100')
  })

  it('unitPrice exports with locale decimal in localized mode', () => {
    const cols = [{ key: 'unitPrice', label: 'Unit Price' }]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map(), {
      localized: true,
      userSettings: { numberFormatLocale: 'nl-BE' },
    })
    const lines = csvLines()
    // nl-BE uses comma as decimal separator
    expect(lines[1]).toBe('"100,00"')
  })

  it('unit prices keep every stored decimal in localized exports', () => {
    const cols = [
      { key: 'unitPrice', label: 'Unit Price' },
      { key: 'maintenanceUnitPrice', label: 'Maintenance Unit Price' },
    ]
    const row = makeRow({ unitPrice: '0.1234', maintenanceUnitPrice: '0.125' })
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map(), {
      localized: true,
      userSettings: { numberFormatLocale: 'nl-BE' },
    })
    expect(csvLines()[1]).toBe('"0,1234","0,125"')
  })

  it.each(['nl-BE', 'de-DE', 'de-CH', 'fr-FR', 'en-US'])(
    'localized %s numbers import back with the same number format',
    (numberFormatLocale) => {
      const row = makeRow({ quantity: '1000', unitPrice: '1234.5', maintenanceQuantity: '12500' })
      const cols = [
        { key: 'quantity', label: 'Quantity' },
        { key: 'unitPrice', label: 'Unit Price' },
        { key: 'maintenanceQuantity', label: 'Maintenance Quantity' },
      ]
      const settings = { numberFormatLocale }
      exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map(), { localized: true, userSettings: settings })
      const cells = parseCsvLine(csvLines()[1])
      expect(cells.map((cell) => parseTypedNumber(cell, settings))).toEqual(['1000', '1234.50', '12500'])
    },
  )

  it('custom field column returns valueText from customFieldValuesMap', () => {
    const cfDef = { id: 1, fieldType: 'text' }
    const col = { key: 'cf_owner', label: 'Owner', _cfDef: cfDef }
    const row = makeRow({ id: 42 })
    const valuesMap = new Map([[42, [{ customFieldDefId: 1, valueText: 'IT Dept' }]]])
    exportFilteredCsv([row], [col], 'en-US', 'EUR', [row], valuesMap)
    const lines = csvLines()
    expect(lines[1]).toBe('IT Dept')
  })

  it('uses the stable custom field key for canonical full-data exports', () => {
    const cfDef = { id: 1, fieldKey: 'cf_contract_owner', fieldType: 'text' }
    const col = { key: 'cf_cf_contract_owner', label: 'Contract Owner', _cfDef: cfDef }
    const row = makeRow({ id: 42 })
    const valuesMap = new Map([[42, [{ customFieldDefId: 1, valueText: 'Alice' }]]])

    exportFilteredCsv([row], [col], 'en-US', 'EUR', [row], valuesMap, {
      stableCustomFieldHeaders: true,
    })

    const lines = csvLines()
    expect(lines[0]).toBe('cf_contract_owner')
    expect(lines[1]).toBe('Alice')
  })

  it('custom field column returns empty string when license id not in map', () => {
    const cfDef = { id: 1, fieldType: 'text' }
    const col = { key: 'cf_owner', label: 'Owner', _cfDef: cfDef }
    const row = makeRow({ id: 99 })
    exportFilteredCsv([row], [col], 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('')
  })

  it('custom boolean field exports true, false, or an empty cell', () => {
    const cfDef = { id: 1, fieldType: 'boolean' }
    const col = { key: 'cf_uses_ai', label: 'Uses AI', _cfDef: cfDef }
    const rows = [makeRow({ id: 1 }), makeRow({ id: 2 }), makeRow({ id: 3 })]
    const valuesMap = new Map([
      [1, [{ customFieldDefId: 1, valueText: 'true' }]],
      [2, [{ customFieldDefId: 1, valueText: 'false' }]],
      [3, [{ customFieldDefId: 1, valueText: null }]],
    ])

    exportFilteredCsv(rows, [col], 'en-US', 'EUR', rows, valuesMap)
    const lines = csvLines()
    expect(lines[1]).toBe('true')
    expect(lines[2]).toBe('false')
    expect(lines[3]).toBe('')
  })

  it('unknown column key produces empty cell', () => {
    const cols = [{ key: 'nonexistent', label: 'X' }]
    exportFilteredCsv([makeRow()], cols, 'en-US', 'EUR', [makeRow()], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('')
  })

  it('exports multiple rows', () => {
    const cols = [{ key: 'publisher', label: 'Publisher' }]
    const rows = [makeRow({ publisherName: 'Acme' }), makeRow({ publisherName: 'Contoso' })]
    exportFilteredCsv(rows, cols, 'en-US', 'EUR', rows, new Map())
    const lines = csvLines()
    expect(lines).toHaveLength(3) // header + 2 data rows
    expect(lines[1]).toBe('Acme')
    expect(lines[2]).toBe('Contoso')
  })

  it('exports License Ref, External Ref, and Currency when selected', () => {
    const row = makeRow({
      licenseRef: 'LT-2026-00001',
      externalRef: 'EXT-123',
    })
    const cols = [
      { key: 'licenseRef', label: 'License Ref' },
      { key: 'externalRef', label: 'External Ref' },
      { key: 'currency', label: 'Currency' },
      { key: 'publisher', label: 'Publisher' },
    ]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[0]).toBe('license_ref,external_ref,currency,publisher_name')
    expect(lines[1]).toBe('LT-2026-00001,EXT-123,EUR,Acme')
  })

  it('exports full notes and history metadata without table truncation', () => {
    const row = makeRow({
      notes: 'A long note that must remain complete in CSV exports.',
      createdByName: 'admin',
      createdAt: '2026-05-01T10:15:00Z',
    })
    const cols = [
      { key: 'notes', label: 'Notes' },
      { key: 'createdBy', label: 'Created By' },
      { key: 'createdAt', label: 'Created' },
    ]
    exportFilteredCsv([row], cols, 'en-US', 'EUR', [row], new Map())
    const lines = csvLines()
    expect(lines[1]).toBe('A long note that must remain complete in CSV exports.,admin,2026-05-01T10:15:00Z')
  })
})
