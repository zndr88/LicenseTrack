import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render as rtlRender, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import DetailPanel from '../components/licenses/DetailPanel.jsx'
import { useAppNavigation } from '../hooks/useAppNavigation.js'
import { disableMaintenance, getCoverageHistory, getLicense, getMaintenanceForParent, linkMaintenanceToParent, updateIncludedSupport, updateLicense } from '../api/licenses.js'

vi.mock('../api/documents.js', () => ({
  getDocuments: vi.fn().mockResolvedValue({ data: [], error: null }),
  uploadDocument: vi.fn(),
  deleteDocument: vi.fn(),
  deleteProcurementDocument: vi.fn(),
  downloadDocument: vi.fn(),
  downloadProcurementDocument: vi.fn(),
  previewDocument: vi.fn(),
  previewProcurementDocument: vi.fn(),
  invokeDocumentAction: vi.fn(),
  listDocumentActions: vi.fn().mockResolvedValue({ data: [], error: null }),
  listDocumentProcessingResults: vi.fn().mockResolvedValue({ data: [], error: null }),
  acceptDocumentProcessingResult: vi.fn(),
  rejectDocumentProcessingResult: vi.fn(),
}))

vi.mock('../api/pluginActions.js', () => ({
  listPluginActions: vi.fn().mockResolvedValue({ data: { actions: [] }, error: null }),
  invokePluginAction: vi.fn(),
}))

vi.mock('../api/pluginSuggestions.js', () => ({
  listPluginSuggestions: vi.fn().mockResolvedValue({ data: [], error: null }),
  acceptPluginSuggestion: vi.fn(),
  rejectPluginSuggestion: vi.fn(),
}))

vi.mock('../api/settings.js', () => ({
  listCustomFields: vi.fn().mockResolvedValue({ data: [], error: null }),
}))

vi.mock('../api/licenses.js', () => ({
  getCustomFieldValues: vi.fn().mockResolvedValue({ data: { values: [] }, error: null }),
  getLicenseProcurementTrail: vi.fn().mockResolvedValue({
    data: {
      licenseId: 1,
      licenseRef: 'LT-2026-00001',
      sourcingRequest: null,
      sourcingItem: null,
      pendingOrder: null,
      conversion: { sourceMatchType: 'none' },
    },
    error: null,
  }),
  getLicense: vi.fn(),
  updateIncludedSupport: vi.fn(),
  upsertCustomFieldValues: vi.fn(),
  getLicenses: vi.fn(),
  updateLicense: vi.fn(),
  patchLicenseField: vi.fn(),
  markLicenseNoticeHandled: vi.fn(),
  deleteLicense: vi.fn(),
  getStats: vi.fn(),
  initiateRenewal: vi.fn(),
  initiateRenewalBundle: vi.fn(),
  cancelRenewal: vi.fn(),
  linkExistingSuccessor: vi.fn(),
  unlinkExistingSuccessor: vi.fn(),
  getMaintenanceForParent: vi.fn(),
  getCoverageHistory: vi.fn().mockResolvedValue({ data: [], error: null }),
  disableMaintenance: vi.fn(),
  linkMaintenanceToParent: vi.fn(),
}))

// Dialogs read the license list through this hook, so tests feed it from the
// allLicenses prop the panel is rendered with.
let mockAllLicenses = []
vi.mock('../hooks/useAllLicenses.js', () => ({
  useAllLicenses: () => ({ licenses: mockAllLicenses, isLoading: false }),
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockAllLicenses = []
})

afterEach(() => {
  vi.unstubAllGlobals()
  getLicense.mockReset()
  linkMaintenanceToParent.mockReset()
})

function render(ui) {
  mockAllLicenses = ui.props?.allLicenses ?? []
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return rtlRender(
    <QueryClientProvider client={queryClient}>
      {ui}
    </QueryClientProvider>
  )
}

const baseLicense = {
  id: 1,
  licenseRef: 'LT-2026-00001',
  publisherName: 'Acme Corp',
  softwareDescription: 'Widget Pro',
  licenseType: 'subscription',
  licenseMetric: 'per_user',
  quantity: '10',
  unitPrice: '50',
  currency: 'EUR',
  startDate: '2024-01-01',
  endDate: '2025-01-01',
  contractNumber: 'C-001',
  poNumber: 'PO-001',
  invoiceNumber: 'INV-001',
  contactEmail: 'vendor@example.com',
  supplier: 'Vendor Inc',
  costCentre: 'IT',
  notes: '',
  portalUrl: null,
  retired: false,
  lifecycleStatus: 'active',
  expirationStatus: 'active',
  isCompletenessExempt: false,
  renewedToId: null,
  renewedFromId: null,
  documentCount: 0,
  documents: { invoice: [], eula: [], entitlement: [] },
  expiration: { status: 'active', label: '200d' },
  completeness: { percentage: 80, isComplete: false, isExempt: false },
}

const baseProps = {
  license: baseLicense,
  user: { id: 2, role: 'viewer' },
  userSettings: {
    visibleInDetail: {
      licenseType: true, licenseMetric: true, quantity: true,
      skuCode: true, unitPrice: true, totalPoPrice: true,
      supplier: true, costCentre: true, notes: true,
    },
    numberFormatLocale: 'en-US',
    displayCurrency: 'EUR',
  },
  globalSettings: { notificationDays: 30, mandatoryFields: [] },
  allLicenses: [baseLicense],
  sourcingItems: [],
  pendingOrders: [],
  contracts: [],
  onClose: vi.fn(),
  onUpdate: vi.fn(),
  onDelete: vi.fn(),
  onCreateRenewal: vi.fn(),
  onCancelRenewal: vi.fn(),
  onNavigateToSourcing: vi.fn(),
  onNavigateToPendingOrder: vi.fn(),
  onNavigateToContract: vi.fn(),
  onCreateContract: vi.fn(),
  onNavigate: vi.fn(),
}

describe('DetailPanel identity references', () => {
  it('shows the external reference next to the LT reference', () => {
    render(
      <DetailPanel
        {...baseProps}
        license={{ ...baseLicense, externalRef: 'EXT-123' }}
      />
    )

    expect(screen.getByText('LT-2026-00001 | EXT-123')).toBeInTheDocument()
  })

  it('shows only the LT reference when no external reference exists', () => {
    render(<DetailPanel {...baseProps} />)

    expect(screen.getByText('LT-2026-00001')).toBeInTheDocument()
    expect(screen.queryByText(/LT-2026-00001 \|/)).not.toBeInTheDocument()
  })

  it.each([
    ['expiring', 'Expires in 10d'],
    ['expired', 'Expired 2d ago'],
  ])('shows the %s coverage flag alongside pending renewal', (expirationStatus, expectedLabel) => {
    render(
      <DetailPanel
        {...baseProps}
        license={{
          ...baseLicense,
          lifecycleStatus: 'pending_renewal',
          expirationStatus,
          daysUntilExpiry: expirationStatus === 'expired' ? -2 : 10,
        }}
      />
    )

    expect(screen.getByText(expectedLabel)).toBeInTheDocument()
    expect(screen.getByText('Pending Renewal')).toBeInTheDocument()
  })
})

describe('DetailPanel scheduled retirement', () => {
  it('explains that a future-dated retirement remains scheduled', async () => {
    const user = userEvent.setup()
    const endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        license={{
          ...baseLicense,
          endDate,
          daysUntilExpiry: 30,
          retirementScheduled: true,
        }}
      />
    )

    expect(screen.getByText('Retires in 30d')).toHaveClass('badge-gray')

    await user.click(screen.getByRole('button', { name: /completeness & flags/i }))

    expect(screen.getByText('Retirement Scheduled')).toBeInTheDocument()
    expect(screen.getByText(`Scheduled to retire after ${endDate}; expiration alerts are suppressed`)).toBeInTheDocument()
  })
})

describe('DetailPanel existing renewal successor', () => {
  it('links an already-purchased active license without requiring a budget owner', async () => {
    const user = userEvent.setup()
    const { linkExistingSuccessor } = await import('../api/licenses.js')
    const onUpdate = vi.fn()
    const successor = {
      ...baseLicense,
      id: 2,
      licenseRef: 'LT-2026-00002',
      softwareDescription: 'Widget Pro Year 2',
      poNumber: 'PO-YEAR-2',
      skuCode: 'YEAR-2',
      licenseMetric: 'per_device',
      lifecycleStatus: null,
      expirationStatus: 'active',
      startDate: '2026-01-01',
      endDate: '2028-01-01',
      renewedFromId: null,
      predecessorId: null,
      renewedToId: null,
    }
    linkExistingSuccessor.mockResolvedValueOnce({
      data: {
        predecessor: {
          ...baseLicense,
          lifecycleStatus: 'renewed',
          renewedToId: 2,
          existingSuccessorLinkedAt: '2026-08-24T12:00:00Z',
        },
        successor: {
          ...successor,
          licenseRef: baseLicense.licenseRef,
          renewedFromId: 1,
          predecessorId: 1,
          licenseRefAliases: ['LT-2026-00002'],
        },
        formerSuccessorLicenseRef: 'LT-2026-00002',
      },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, poNumber: '', expirationStatus: 'expiring' }}
        allLicenses={[baseLicense, successor]}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByRole('button', { name: /link existing successor/i }))
    expect(screen.getByRole('dialog', { name: /link existing successor/i })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /lt-2026-00002/i }))
    await user.click(screen.getByRole('button', { name: /link as renewal/i }))

    await waitFor(() => {
      expect(linkExistingSuccessor).toHaveBeenCalledWith(1, 2)
      expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({ lifecycleStatus: 'renewed' }))
      expect(onUpdate).toHaveBeenCalledWith(2, expect.objectContaining({
        licenseRef: 'LT-2026-00001',
        licenseRefAliases: ['LT-2026-00002'],
      }))
    })
  })

  it('offers unlink only for renewals created from an existing successor', () => {
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{
          ...baseLicense,
          lifecycleStatus: 'renewed',
          renewedToId: 2,
          existingSuccessorLinkedAt: '2026-08-24T12:00:00Z',
        }}
      />
    )

    expect(screen.getByRole('button', { name: /^unlink$/i })).toBeInTheDocument()
  })
})

describe('DetailPanel legacy-unlinked maintenance', () => {
  const legacyMaintenance = {
    ...baseLicense,
    id: 7,
    licenseType: 'maintenance',
    isLegacyUnlinkedMaintenance: true,
    parentLicenseId: null,
    maintenanceParentIds: [],
  }

  it('shows the warning without a mutation action to viewers', () => {
    render(<DetailPanel {...baseProps} license={legacyMaintenance} />)

    expect(screen.getByText(/legacy unlinked maintenance/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Link parent' })).not.toBeInTheDocument()
  })

  it('shows editors the Link parent action and opens the linking modal', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'editor' }}
        license={legacyMaintenance}
        allLicenses={[legacyMaintenance, { ...baseLicense, id: 42, licenseType: 'perpetual', licenseRef: 'LT-42' }]}
      />
    )

    await user.click(screen.getByRole('button', { name: 'Link parent' }))
    expect(screen.getByRole('dialog', { name: /link legacy maintenance/i })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /LT-42/i })).toBeInTheDocument()
  })

  it('removes the warning and exposes parent navigation after a successful link refresh', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()
    const refreshed = { ...legacyMaintenance, isLegacyUnlinkedMaintenance: false, parentLicenseId: 42, maintenanceParentIds: [42] }
    const parent = { ...baseLicense, id: 42, licenseRef: 'LT-42', licenseType: 'perpetual' }
    const { rerender } = render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
        license={legacyMaintenance}
        allLicenses={[legacyMaintenance, parent]}
      />
    )
    linkMaintenanceToParent.mockResolvedValueOnce({ data: {}, error: null })
    getLicense.mockResolvedValueOnce({ data: refreshed, error: null }).mockResolvedValueOnce({ data: parent, error: null })

    await user.click(screen.getByRole('button', { name: 'Link parent' }))
    await user.click(screen.getByRole('option', { name: /LT-42/i }))
    await user.click(screen.getByRole('button', { name: 'Link maintenance' }))
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(7, refreshed))

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DetailPanel
          {...baseProps}
          user={{ id: 2, role: 'admin' }}
          onUpdate={onUpdate}
          license={refreshed}
          allLicenses={[refreshed, parent]}
        />
      </QueryClientProvider>
    )
    expect(screen.queryByText(/legacy unlinked maintenance/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /navigate to parent license/i })).toBeInTheDocument()
  })
})

describe('DetailPanel commercial details', () => {
  it('orders quantity fields as purchase, per-unit, then effective', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        license={{ ...baseLicense, quantity: '4', quantityPerUnit: '25' }}
        userSettings={{
          ...baseProps.userSettings,
          visibleInDetail: {
            ...baseProps.userSettings.visibleInDetail,
            quantity: true,
            quantityPerUnit: true,
            effectiveQuantity: true,
          },
        }}
      />
    )

    await user.click(screen.getByText('Details'))

    await screen.findByText('Purchase Quantity')
    const labels = Array.from(document.querySelectorAll('#dp-section-commercial .dp-field-label'))
      .map((label) => label.textContent)

    expect(labels.indexOf('Purchase Quantity')).toBeLessThan(labels.indexOf('Quantity per Unit'))
    expect(labels.indexOf('Quantity per Unit')).toBeLessThan(labels.indexOf('Effective Quantity'))
  })

  it.each([
    ['5', '0', '€0.00'],
    ['5', '-10', '-€50.00'],
  ])('shows calculated totals for quantity %s and unit price %s', async (quantity, unitPrice, expected) => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        license={{ ...baseLicense, quantity, unitPrice }}
      />
    )

    await user.click(screen.getByText('Details'))

    const label = await screen.findByText('Line Total')
    expect(label.parentElement).toHaveTextContent(expected)
  })
})

describe('DetailPanel maintenance support details', () => {
  it('reloads the support currency when switching parents with maintenance open', async () => {
    const user = userEvent.setup()
    let resolveHistory
    getMaintenanceForParent
      .mockResolvedValueOnce({ data: [{ id: 11, currency: 'USD' }], error: null })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveHistory = resolve }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const panel = (id, cost) => (
      <QueryClientProvider client={queryClient}>
        <DetailPanel {...baseProps} license={{
          ...baseLicense,
          id,
          licenseType: 'perpetual',
          hasMaintenance: true,
          activeMaintenanceId: id + 10,
          maintenanceCoverage: 'separately_tracked',
          maintenanceCost: cost,
        }} />
      </QueryClientProvider>
    )
    const { rerender } = rtlRender(panel(1, '100'))
    await user.click(screen.getByText('Maintenance'))
    expect(await screen.findByText('$100.00')).toBeInTheDocument()

    rerender(panel(2, '200'))
    await waitFor(() => expect(getMaintenanceForParent).toHaveBeenLastCalledWith(2))
    expect(screen.queryByText('€200.00')).not.toBeInTheDocument()
    expect(screen.queryByText('$100.00')).not.toBeInTheDocument()

    await act(async () => {
      resolveHistory({ data: [{ id: 12, currency: 'GBP' }], error: null })
    })
    expect(await screen.findByText('£200.00')).toBeInTheDocument()
  })

  it('shows included subscription support without repeating the term dates and cost', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        license={{
          ...baseLicense,
          licenseType: 'subscription',
          maintenanceCoverage: 'included',
          maintenanceStartDate: '2026-01-01',
          maintenanceEndDate: '2026-12-31',
          maintenanceCost: '500',
        }}
      />
    )

    await user.click(screen.getByText('Maintenance'))

    expect(screen.getByText('Included')).toBeInTheDocument()
    expect(screen.getByText(/Maintenance is part of the subscription term and price/)).toBeInTheDocument()
    expect(screen.queryByText('Maintenance Start')).not.toBeInTheDocument()
    expect(screen.queryByText('Total Maintenance Cost (coverage period)')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add maintenance record/i })).not.toBeInTheDocument()
  })

  it('keeps included support dates and cost for perpetual licenses', async () => {
    const user = userEvent.setup()
    getMaintenanceForParent.mockResolvedValue({ data: [], error: null })
    getCoverageHistory.mockResolvedValue({ data: [], error: null })
    render(
      <DetailPanel
        {...baseProps}
        license={{
          ...baseLicense,
          licenseType: 'perpetual',
          endDate: null,
          maintenanceCoverage: 'included',
          maintenanceStartDate: '2026-01-01',
          maintenanceEndDate: '2026-12-31',
          maintenanceCost: '500',
        }}
      />
    )

    await user.click(screen.getByText('Maintenance'))

    expect(screen.getByText('Maintenance Start')).toBeInTheDocument()
    expect(screen.getByText('31/12/2026')).toBeInTheDocument()
  })
})

describe('DetailPanel disable maintenance', () => {
  it('refreshes the coverage history after disabling maintenance', async () => {
    const user = userEvent.setup()
    const license = {
      ...baseLicense,
      licenseType: 'perpetual',
      endDate: null,
      hasMaintenance: true,
      activeMaintenanceId: 11,
      maintenanceCoverage: 'separately_tracked',
    }
    getMaintenanceForParent.mockResolvedValue({ data: [{ id: 11, currency: 'EUR' }], error: null })
    getCoverageHistory
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValue({
        data: [{ id: 1, maintenanceId: 11, startDate: '2025-01-01', endDate: '2026-12-11' }],
        error: null,
      })
    disableMaintenance.mockResolvedValue({
      data: { ...license, hasMaintenance: false, activeMaintenanceId: null },
      error: null,
    })
    render(<DetailPanel {...baseProps} user={{ id: 2, role: 'editor' }} license={license} />)

    await user.click(screen.getByText('Maintenance'))
    expect(screen.queryByRole('button', { name: /coverage history/i })).not.toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: /disable linked contract/i }))

    await waitFor(() => expect(disableMaintenance).toHaveBeenCalledWith(1))
    expect(await screen.findByRole('button', { name: /coverage history/i })).toBeInTheDocument()
  })
})

describe('DetailPanel secondary contacts', () => {
  it('lists every linked parent for shared maintenance records', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    const parentOne = {
      ...baseLicense,
      id: 10,
      licenseRef: 'LT-2026-00010',
      publisherName: 'JetBrains',
      softwareDescription: 'All Products Pack',
      licenseType: 'perpetual',
      poNumber: 'PO-10',
    }
    const parentTwo = {
      ...baseLicense,
      id: 20,
      licenseRef: 'LT-2026-00020',
      publisherName: 'JetBrains',
      softwareDescription: 'DataGrip Pack',
      licenseType: 'perpetual',
      poNumber: 'PO-20',
    }

    render(
      <DetailPanel
        {...baseProps}
        license={{
          ...baseLicense,
          id: 30,
          licenseRef: 'LT-2026-00030',
          licenseType: 'maintenance',
          parentLicenseId: 10,
          maintenanceParentIds: [10, 20],
        }}
        allLicenses={[parentOne, parentTwo]}
        onNavigate={onNavigate}
      />
    )

    expect(screen.queryByRole('button', { name: /navigate to parent license/i })).not.toBeInTheDocument()

    await user.click(screen.getByText('Relationships'))

    expect(screen.getByText('Linked Parent Licenses')).toBeInTheDocument()
    expect(screen.getByText('JetBrains - All Products Pack')).toBeInTheDocument()
    expect(screen.getByText('JetBrains - DataGrip Pack')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /open linked parent license lt-2026-00020/i }))

    expect(onNavigate).toHaveBeenCalledWith(20)
  })

  it('edits secondary contacts from the people section', async () => {
    const user = userEvent.setup()
    updateLicense.mockResolvedValue({
      data: {
        ...baseLicense,
        budgetOwnerEmail: 'owner@example.com',
        secondaryContacts: ['legal@example.com'],
      },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{
          ...baseLicense,
          budgetOwnerEmail: 'owner@example.com',
          secondaryContacts: ['secondary@example.com'],
        }}
      />
    )

    await user.click(screen.getByText('Relationships'))
    await user.click(screen.getByRole('button', { name: /edit secondary contacts/i }))
    const input = screen.getByLabelText('Secondary contact')
    await user.clear(input)
    await user.type(input, 'legal@example.com')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(updateLicense).toHaveBeenCalledWith(1, {
        secondaryContacts: ['legal@example.com'],
      })
    })
  })
})

describe('DetailPanel procurement milestones', () => {
  it('normalizes a blank purchase date when saving the full edit form', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, purchaseDate: null }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    await user.clear(screen.getByLabelText('End Date'))
    await user.type(screen.getByLabelText('End Date'), '2026-10-06')
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
        endDate: '2026-10-06',
        purchaseDate: null,
      }))
    })
  })

  it('shows request and purchase dates under key dates and contract', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        license={{
          ...baseLicense,
          requestDate: '2026-05-02T13:45:00Z',
          purchaseDate: '2026-05-04T09:15:00Z',
        }}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))

    expect(screen.getByText('Request Date')).toBeInTheDocument()
    expect(screen.getByText('02/05/2026')).toBeInTheDocument()
    expect(screen.getByText('Purchase Date')).toBeInTheDocument()
    expect(screen.getByText('04/05/2026')).toBeInTheDocument()
  })

  it('marks a notice deadline handled from the key dates section', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()
    const { markLicenseNoticeHandled } = await import('../api/licenses.js')
    markLicenseNoticeHandled.mockResolvedValue({
      data: {
        ...baseLicense,
        noticeDate: '2026-07-26',
        noticeHandledAt: '2026-06-26T07:00:00Z',
        noticeHandledByUserId: 2,
      },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, noticeDate: '2026-07-26' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))
    await user.click(screen.getByRole('button', { name: /mark handled/i }))

    await waitFor(() => {
      expect(markLicenseNoticeHandled).toHaveBeenCalledWith(1)
    })
    expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      noticeHandledAt: '2026-06-26T07:00:00Z',
      noticeHandledByUserId: 2,
    }))
    expect(screen.getByRole('status')).toHaveTextContent('Notice deadline marked handled.')
    expect(screen.getByRole('status')).toHaveClass('msg-success')
  })

  it('shows a failed notice update as an error that stays until dismissed', async () => {
    const user = userEvent.setup()
    const { markLicenseNoticeHandled } = await import('../api/licenses.js')
    markLicenseNoticeHandled.mockResolvedValue({ data: null, error: 'Server unavailable' })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, noticeDate: '2026-07-26' }}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))
    await user.click(screen.getByRole('button', { name: /mark handled/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Notice update failed: Server unavailable')
    expect(alert).toHaveClass('msg-error')

    await user.click(within(alert).getByRole('button', { name: 'Dismiss message' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('DetailPanel renewal bundles', () => {
  it('initiates one bundle request for same-PO same-end-date siblings', async () => {
    const user = userEvent.setup()
    const onCreateRenewal = vi.fn()
    const onCreateRenewalBundle = vi.fn().mockResolvedValue({ ok: true, data: {} })
    const renewalLicense = {
      ...baseLicense,
      budgetOwnerEmail: 'owner@example.com',
      poNumber: 'PO-BUNDLE-1',
      endDate: '2026-01-01',
      expirationStatus: 'expiring',
    }
    const sibling = {
      ...baseLicense,
      id: 2,
      softwareDescription: 'Widget Add-on',
      budgetOwnerEmail: 'owner@example.com',
      poNumber: 'PO-BUNDLE-1',
      endDate: '2026-01-01',
      expirationStatus: 'expiring',
    }

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={renewalLicense}
        allLicenses={[renewalLicense, sibling]}
        onCreateRenewal={onCreateRenewal}
        onCreateRenewalBundle={onCreateRenewalBundle}
      />
    )

    expect(screen.getByText(/2 licenses share PO PO-BUNDLE-1 and the same end date.*one sourcing request is created with a line per selected license/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /2 of 2 licenses selected/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /initiate renewal \(2 licenses\)/i }))

    await waitFor(() => {
      expect(onCreateRenewalBundle).toHaveBeenCalledWith([1, 2])
    })
    expect(onCreateRenewal).not.toHaveBeenCalled()
  })
})

describe('DetailPanel history', () => {
  it('shows creator and record timestamps in a history section', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        license={{
          ...baseLicense,
          createdBy: 7,
          createdByName: 'creator-account',
          createdByEmail: 'creator@example.com',
          createdAt: '2026-05-02T13:45:00Z',
          updatedAt: '2026-05-04T09:15:00Z',
        }}
      />
    )

    await user.click(screen.getByText('History'))

    const recordIdLabel = screen.getByText('License Record ID')
    expect(recordIdLabel.parentElement).toHaveTextContent('1')
    expect(screen.getByText('Created By')).toBeInTheDocument()
    expect(screen.getByText('creator-account')).toBeInTheDocument()
    expect(screen.getByText('Created')).toBeInTheDocument()
    expect(screen.getByText('02/05/2026 13:45')).toBeInTheDocument()
    expect(screen.getByText('Last Updated')).toBeInTheDocument()
    expect(screen.getByText('04/05/2026 09:15')).toBeInTheDocument()
  })

  it('shows linked procurement trail records and navigation actions', async () => {
    const user = userEvent.setup()
    const { getLicenseProcurementTrail } = await import('../api/licenses.js')
    getLicenseProcurementTrail.mockResolvedValueOnce({
      data: {
        licenseId: 1,
        licenseRef: 'LT-2026-00001',
        sourcingRequest: {
          id: 42,
          status: 'converted',
          supplier: 'Reseller One',
          contactEmail: 'sales@example.com',
          notes: null,
          createdAt: '2026-05-02T13:45:00Z',
          updatedAt: '2026-05-03T13:45:00Z',
          quoteDocuments: [{ id: 7, originalFilename: 'quote.pdf', category: 'quote', uploadedAt: '2026-05-02T14:00:00Z' }],
        },
        sourcingItem: {
          id: 99,
          status: 'converted',
          publisherName: 'Acme Corp',
          softwareDescription: 'Widget Pro',
          quantity: '10',
          estimatedUnitPrice: '50',
          estimatedTotalPrice: '500',
          currency: 'EUR',
          renewalForLicenseId: null,
          cotermPredecessorIds: null,
        },
        pendingOrder: {
          id: 77,
          poNumber: 'PO-001',
          status: 'converted',
          supplier: 'Reseller One',
          notes: null,
          createdAt: '2026-05-04T09:15:00Z',
          updatedAt: '2026-05-05T09:15:00Z',
          documents: [{ id: 8, originalFilename: 'invoice.pdf', category: 'invoice', uploadedAt: '2026-05-05T10:00:00Z' }],
        },
        conversion: {
          pendingOrderId: 77,
          sourceSourcingItemId: 99,
          sourceMatchType: 'exact',
          requestDate: '2026-05-02T13:45:00Z',
          purchaseDate: '2026-05-04T09:15:00Z',
        },
      },
      error: null,
    })

    render(<DetailPanel {...baseProps} />)

    await user.click(screen.getByText('History'))

    expect(await screen.findByText('Procurement Trail')).toBeInTheDocument()
    expect(screen.getByText('Sourcing Request')).toBeInTheDocument()
    expect(screen.getByText(/Sourcing Request ID #42/)).toBeInTheDocument()
    expect(screen.getByText('Sourcing Line')).toBeInTheDocument()
    expect(screen.getByText(/Sourcing Line ID #99/)).toBeInTheDocument()
    expect(screen.getByText('Pending Order')).toBeInTheDocument()
    expect(screen.getByText(/PO-001/)).toBeInTheDocument()
    expect(screen.getByText(/Pending Order #77/)).toBeInTheDocument()
    expect(screen.queryByText('Evidence')).not.toBeInTheDocument()
    expect(screen.queryByText('Quote x1')).not.toBeInTheDocument()
    expect(screen.queryByText('Invoice x1')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /view sourcing/i }))
    expect(baseProps.onNavigateToSourcing).toHaveBeenCalledWith(99)
    await user.click(screen.getByRole('button', { name: /view order/i }))
    expect(baseProps.onNavigateToPendingOrder).toHaveBeenCalledWith(77)
  })
})

describe('DetailPanel email supplier scope', () => {
  it('groups only lines from the same purchase and supplier', async () => {
    const user = userEvent.setup()
    const first = { ...baseLicense, pendingOrderId: 10, supplier: 'X' }
    const samePurchase = {
      ...baseLicense,
      id: 2,
      pendingOrderId: 10,
      supplier: 'X',
      softwareDescription: 'Widget Add-on',
    }
    const otherPurchase = {
      ...baseLicense,
      id: 3,
      pendingOrderId: 20,
      supplier: 'Y',
      softwareDescription: 'Widget Service',
    }

    render(
      <DetailPanel
        {...baseProps}
        license={first}
        allLicenses={[first, samePurchase, otherPurchase]}
      />
    )

    await user.click(screen.getByRole('link', { name: /email supplier/i }))

    expect(screen.getByText(/This PO has 2 license lines for Acme Corp/i)).toBeInTheDocument()
  })

  it('prompts for same-PO same-publisher license lines using case-insensitive matching', async () => {
    const user = userEvent.setup()
    const siblingLicense = {
      ...baseLicense,
      id: 2,
      publisherName: ' acme corp ',
      softwareDescription: 'Widget Add-on',
      contractNumber: 'C-002',
      invoiceNumber: 'INV-002',
      quantity: '5',
      skuCode: 'ADDON-5',
    }
    const otherPublisherLicense = {
      ...baseLicense,
      id: 3,
      publisherName: 'Other Corp',
      softwareDescription: 'Other Suite',
    }

    render(
      <DetailPanel
        {...baseProps}
        allLicenses={[baseLicense, siblingLicense, otherPublisherLicense]}
      />
    )

    await user.click(screen.getByRole('link', { name: /email supplier/i }))

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText(/This PO has 2 license lines for Acme Corp/i)).toBeInTheDocument()

    const allMatchingLink = screen.getByRole('link', { name: /all matching licenses/i })
    const decodedHref = decodeURIComponent(allMatchingLink.getAttribute('href'))
    expect(decodedHref).toContain('mailto:vendor@example.com?subject=Re: PO PO-001 - Acme Corp licenses')
    expect(decodedHref).toContain('1. Widget Pro')
    expect(decodedHref).toContain('2. Widget Add-on')
    expect(decodedHref).not.toContain('Other Suite')

    const singleLink = screen.getByRole('link', { name: /this license only/i })
    const decodedSingleHref = decodeURIComponent(singleLink.getAttribute('href'))
    expect(decodedSingleHref).toContain('Re: Contract C-001 - Widget Pro')
    expect(decodedSingleHref).not.toContain('Widget Add-on')
  })

  it('keeps a direct mailto link when no same-publisher PO sibling exists', async () => {
    render(
      <DetailPanel
        {...baseProps}
        allLicenses={[
          baseLicense,
          { ...baseLicense, id: 2, publisherName: 'Other Corp', softwareDescription: 'Other Suite' },
        ]}
      />
    )

    const emailLink = screen.getByRole('link', { name: /email supplier/i })
    expect(decodeURIComponent(emailLink.getAttribute('href'))).toContain('Re: Contract C-001 - Widget Pro')
  })
})

describe('DetailPanel — portal URL', () => {
  it('does not render Portal URL label when portalUrl is null', async () => {
    render(<DetailPanel {...baseProps} />)
    await waitFor(() => {
      expect(screen.queryByText('Portal URL')).not.toBeInTheDocument()
    })
  })

  it('renders editable Portal URL row for SaaS licenses even when blank', async () => {
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, licenseType: 'saas', portalUrl: null }}
      />
    )
    const detailsBtn = await screen.findByRole('button', { name: /^details$/i })
    fireEvent.click(detailsBtn)

    expect(screen.getByText('Portal URL')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /edit portal url/i })).toBeInTheDocument()
  })

  it('does not render Portal URL when licenseType is not saas even with a portalUrl', async () => {
    const props = {
      ...baseProps,
      license: { ...baseLicense, licenseType: 'perpetual', portalUrl: 'https://example.com' },
    }
    render(<DetailPanel {...props} />)
    await waitFor(() => {
      expect(screen.queryByText('Portal URL')).not.toBeInTheDocument()
    })
  })

  it('renders Portal URL as an anchor with correct attributes when saas + portalUrl set', async () => {
    const props = {
      ...baseProps,
      license: { ...baseLicense, licenseType: 'saas', portalUrl: 'https://portal.example.com' },
    }
    render(<DetailPanel {...props} />)
    // The 'Details' section header (commercial) is closed by default — open it
    const detailsBtn = await screen.findByRole('button', { name: /^details$/i })
    fireEvent.click(detailsBtn)
    await waitFor(() => {
      const link = screen.getByRole('link', { name: /portal\.example\.com/i })
      expect(link).toHaveAttribute('href', 'https://portal.example.com')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    })
  })
})

describe('DetailPanel — custom fields section', () => {
  it('does not render Custom Fields section header when listCustomFields returns empty', async () => {
    render(<DetailPanel {...baseProps} />)
    await waitFor(() => {
      expect(screen.queryByText('Custom Fields')).not.toBeInTheDocument()
    })
  })

  it('renders Custom Fields section header when defs are returned', async () => {
    const { listCustomFields } = await import('../api/settings.js')
    listCustomFields.mockResolvedValueOnce({
      data: [{
        id: 1, name: 'Contract Owner', fieldKey: 'contract_owner',
        fieldType: 'text', displayOrder: 0,
      }],
      error: null,
    })
    render(<DetailPanel {...baseProps} />)
    await waitFor(() => {
      expect(screen.getByText('Custom Fields')).toBeInTheDocument()
    })
  })

  it('does not render Custom Fields section when all defs have visibleInDetail explicitly false', async () => {
    const { listCustomFields } = await import('../api/settings.js')
    listCustomFields.mockResolvedValueOnce({
      data: [{
        id: 1, name: 'Contract Owner', fieldKey: 'contract_owner',
        fieldType: 'text', displayOrder: 0,
      }],
      error: null,
    })
    const props = {
      ...baseProps,
      userSettings: {
        ...baseProps.userSettings,
        visibleInDetail: {
          ...baseProps.userSettings.visibleInDetail,
          cf_contract_owner: false,
        },
      },
    }
    render(<DetailPanel {...props} />)
    await waitFor(() => {
      expect(screen.queryByText('Custom Fields')).not.toBeInTheDocument()
    })
  })

  it('saves a custom text field through the field edit modal', async () => {
    const user = userEvent.setup()
    const { listCustomFields } = await import('../api/settings.js')
    const { getCustomFieldValues, upsertCustomFieldValues } = await import('../api/licenses.js')
    listCustomFields.mockResolvedValueOnce({
      data: [{
        id: 7, name: 'Contract Owner', fieldKey: 'contract_owner',
        fieldType: 'text', displayOrder: 0,
      }],
      error: null,
    })
    getCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 7, valueText: 'Alice' }] },
      error: null,
    })
    upsertCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 7, valueText: 'Bob' }] },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^custom fields$/i }))
    await user.click(screen.getByRole('button', { name: /edit contract owner/i }))
    const input = screen.getByDisplayValue('Alice')
    await user.clear(input)
    await user.type(input, 'Bob')
    expect(input).toHaveValue('Bob')
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(upsertCustomFieldValues).toHaveBeenCalledWith(1, {
        values: [{ customFieldDefId: 7, valueText: 'Bob' }],
      })
    })
  })

  it('displays boolean and blank custom field values', async () => {
    const user = userEvent.setup()
    const { listCustomFields } = await import('../api/settings.js')
    const { getCustomFieldValues } = await import('../api/licenses.js')
    listCustomFields.mockResolvedValueOnce({
      data: [
        {
          id: 8, name: 'Approval Required', fieldKey: 'approval_required',
          fieldType: 'boolean', displayOrder: 0,
        },
        {
          id: 9, name: 'Empty Field', fieldKey: 'empty_field',
          fieldType: 'text', displayOrder: 1,
        },
      ],
      error: null,
    })
    getCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 8, valueText: 'true' }] },
      error: null,
    })

    render(<DetailPanel {...baseProps} />)

    await user.click(await screen.findByRole('button', { name: /^custom fields$/i }))
    expect(screen.getByText('Approval Required')).toBeInTheDocument()
    expect(screen.getByText('True')).toBeInTheDocument()

    const blankRow = screen.getByText('Empty Field').closest('.dp-field')
    expect(within(blankRow).getByText('—')).toBeInTheDocument()
  })

  it('saves a custom boolean field through the field edit modal', async () => {
    const user = userEvent.setup()
    const { listCustomFields } = await import('../api/settings.js')
    const { getCustomFieldValues, upsertCustomFieldValues } = await import('../api/licenses.js')
    upsertCustomFieldValues.mockClear()
    listCustomFields.mockResolvedValueOnce({
      data: [{
        id: 8, name: 'Approval Required', fieldKey: 'approval_required',
        fieldType: 'boolean', displayOrder: 0,
      }],
      error: null,
    })
    getCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 8, valueText: 'false' }] },
      error: null,
    })
    upsertCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 8, valueText: 'true' }] },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^custom fields$/i }))
    await user.click(screen.getByRole('button', { name: /edit approval required/i }))
    await user.selectOptions(screen.getByRole('combobox'), 'true')
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(upsertCustomFieldValues).toHaveBeenCalledWith(1, {
        values: [{ customFieldDefId: 8, valueText: 'true' }],
      })
    })
  })

  it('saves a custom number field through the field edit modal', async () => {
    const user = userEvent.setup()
    const { listCustomFields } = await import('../api/settings.js')
    const { getCustomFieldValues, upsertCustomFieldValues } = await import('../api/licenses.js')
    upsertCustomFieldValues.mockClear()
    listCustomFields.mockResolvedValueOnce({
      data: [{
        id: 10, name: 'Seat Buffer', fieldKey: 'seat_buffer',
        fieldType: 'number', displayOrder: 0,
      }],
      error: null,
    })
    getCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 10, valueText: '12' }] },
      error: null,
    })
    upsertCustomFieldValues.mockResolvedValueOnce({
      data: { values: [{ customFieldDefId: 10, valueText: '24' }] },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^custom fields$/i }))
    await user.click(screen.getByRole('button', { name: /edit seat buffer/i }))
    const input = screen.getByDisplayValue('12')
    expect(input).toHaveAttribute('type', 'number')
    await user.clear(input)
    await user.type(input, '24')
    expect(input).toHaveValue(24)
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(upsertCustomFieldValues).toHaveBeenCalledWith(1, {
        values: [{ customFieldDefId: 10, valueText: '24' }],
      })
    })
  })

  it('toggles renewal notifications from completeness and flags', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, renewalNotificationsEnabled: true }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByRole('button', { name: /^completeness & flags$/i }))
    await user.click(screen.getByRole('switch', { name: /toggle renewal notifications/i }))

    expect(onUpdate).toHaveBeenCalledWith(1, {
      renewalNotificationsEnabled: false,
    })
  })
})

describe('DetailPanel documents', () => {
  it('labels a pending-order document before its shared PO scope', async () => {
    const user = userEvent.setup()
    const { getDocuments } = await import('../api/documents.js')
    getDocuments.mockResolvedValueOnce({
      data: [{
        id: 9,
        category: 'invoice',
        original_filename: 'invoice.pdf',
        file_size: 2048,
        uploaded_at: '2026-01-01T00:00:00Z',
        pending_order_id: 5,
        shared_po_number: 'PO-1',
      }],
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText(/Shared purchase/)).toBeInTheDocument()
    expect(screen.queryByText(/Shared - PO/)).not.toBeInTheDocument()
  })

  it('labels procurement uploads from pending-order licenses as shared purchase evidence', async () => {
    const user = userEvent.setup()

    render(
      <DetailPanel
        {...baseProps}
        license={{ ...baseLicense, pendingOrderId: 42 }}
        user={{ id: 2, role: 'admin' }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))

    expect(await screen.findByRole('button', { name: 'Upload invoice (shared purchase)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload quote (shared purchase)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload purchase order (shared purchase)' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Quote document scope: Shared' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('switch', { name: 'EULA document scope: Single' })).toHaveAttribute('aria-checked', 'false')
    await user.click(screen.getByRole('switch', { name: 'Quote document scope: Shared' }))
    expect(screen.getByRole('button', { name: 'Upload quote' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Quote document scope: Single' })).toHaveAttribute('aria-checked', 'false')
  })

  it('hides license document download actions for read-only viewers', async () => {
    const user = userEvent.setup()
    const { getDocuments, downloadDocument } = await import('../api/documents.js')
    getDocuments.mockResolvedValueOnce({
      data: [{
        id: 9,
        category: 'invoice',
        original_filename: 'invoice.pdf',
        file_size: 2048,
        uploaded_at: '2026-01-01T00:00:00Z',
      }],
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'viewer', allowDownloads: false }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText('invoice.pdf')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^download$/i })).not.toBeInTheDocument()
    expect(downloadDocument).not.toHaveBeenCalled()
  })

  it('removes a document and refreshes the license document count', async () => {
    const user = userEvent.setup()
    const { getDocuments, deleteDocument } = await import('../api/documents.js')
    const { getLicense } = await import('../api/licenses.js')
    const onUpdate = vi.fn()
    getDocuments
      .mockResolvedValueOnce({
        data: [{
          id: 9,
          category: 'invoice',
          original_filename: 'invoice.pdf',
          file_size: 2048,
          uploaded_at: '2026-01-01T00:00:00Z',
        }],
        error: null,
      })
      .mockResolvedValueOnce({ data: [], error: null })
    deleteDocument.mockResolvedValueOnce({ error: null })
    getLicense.mockResolvedValueOnce({ data: { completenessPct: 100 }, error: null })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText('invoice.pdf')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^remove$/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^remove$/i }))

    await waitFor(() => {
      expect(deleteDocument).toHaveBeenCalledWith(9)
      expect(onUpdate).toHaveBeenCalledWith(1, {
        documentCount: 0,
        availableDocumentCount: 0,
        missingDocumentCount: 0,
        unavailableDocumentCount: 0,
        completenessPct: 100,
      })
    })
  })

  it('keeps missing document rows visible and disables download', async () => {
    const user = userEvent.setup()
    const { getDocuments, downloadDocument } = await import('../api/documents.js')
    getDocuments.mockResolvedValueOnce({
      data: [
        {
          id: 9,
          category: 'invoice',
          original_filename: 'invoice.pdf',
          file_size: 2048,
          uploaded_at: '2026-01-01T00:00:00Z',
          file_availability: 'missing',
        },
      ],
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin', allowDownloads: true }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText('invoice.pdf')).toBeInTheDocument()
    expect(screen.getByText('File missing')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^download$/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^documents/i })).toHaveTextContent('Documents (1)')

    await user.click(screen.getByRole('button', { name: /^download$/i }))
    expect(downloadDocument).not.toHaveBeenCalled()
  })

  it('shows the specific missing-file error when a download fails after load', async () => {
    const user = userEvent.setup()
    const { getDocuments, downloadDocument } = await import('../api/documents.js')
    getDocuments.mockResolvedValueOnce({
      data: [
        {
          id: 9,
          category: 'invoice',
          original_filename: 'invoice.pdf',
          file_size: 2048,
          uploaded_at: '2026-01-01T00:00:00Z',
          file_availability: 'available',
        },
      ],
      error: null,
    })
    downloadDocument.mockResolvedValueOnce({
      error: 'The document record exists, but the file is missing from managed storage.',
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin', allowDownloads: true }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    await user.click(await screen.findByRole('button', { name: /^download$/i }))

    expect(await screen.findByText('The document record exists, but the file is missing from managed storage.')).toBeInTheDocument()
    expect(downloadDocument).toHaveBeenCalledWith(9, 'invoice.pdf')
  })

  it('shows PDF preview actions only for available PDFs and forwards preview requests', async () => {
    const user = userEvent.setup()
    const { getDocuments } = await import('../api/documents.js')
    const onPreviewDocument = vi.fn()
    getDocuments.mockResolvedValueOnce({
      data: [
        {
          id: 9,
          category: 'invoice',
          original_filename: 'invoice.pdf',
          mime_type: 'application/pdf',
          file_size: 2048,
          uploaded_at: '2026-01-01T00:00:00Z',
          file_availability: 'available',
        },
        {
          id: 10,
          category: 'invoice',
          original_filename: 'notes.txt',
          mime_type: 'text/plain',
          file_size: 1024,
          uploaded_at: '2026-01-01T00:00:00Z',
          file_availability: 'available',
        },
        {
          id: 11,
          category: 'invoice',
          original_filename: 'missing.pdf',
          file_size: 1024,
          uploaded_at: '2026-01-01T00:00:00Z',
          file_availability: 'missing',
        },
      ],
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin', allowDownloads: true }}
        onPreviewDocument={onPreviewDocument}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText('invoice.pdf')).toBeInTheDocument()
    expect(screen.getByText('notes.txt')).toBeInTheDocument()
    expect(screen.getByText('missing.pdf')).toBeInTheDocument()

    const previewButtons = screen.getAllByRole('button', { name: /^preview$/i })
    expect(previewButtons).toHaveLength(1)
    await user.click(previewButtons[0])

    expect(onPreviewDocument).toHaveBeenCalledWith(expect.objectContaining({
      id: 9,
      original_filename: 'invoice.pdf',
    }))
    expect(screen.queryByRole('dialog', { name: /pdf preview/i })).not.toBeInTheDocument()
  })

  it('refreshes processing suggestions after requesting document processing', async () => {
    const user = userEvent.setup()
    const {
      getDocuments,
      invokeDocumentAction,
      listDocumentActions,
      listDocumentProcessingResults,
    } = await import('../api/documents.js')

    getDocuments.mockResolvedValueOnce({
      data: [{
        id: 9,
        category: 'invoice',
        original_filename: 'invoice.pdf',
        file_size: 2048,
        uploaded_at: '2026-01-01T00:00:00Z',
      }],
      error: null,
    })
    listDocumentActions.mockResolvedValueOnce({
      data: [{
        key: 'request_processing',
        label: 'Request processing',
        description: 'Emit a document action event for an external processor.',
      }],
      error: null,
    })
    listDocumentProcessingResults
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
    invokeDocumentAction.mockResolvedValueOnce({ data: { status: 'accepted' }, error: null })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText('invoice.pdf')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^request processing$/i }))

    await waitFor(() => {
      expect(invokeDocumentAction).toHaveBeenCalledWith('request_processing', {
        documentType: 'license_document',
        documentId: 9,
      })
      expect(listDocumentProcessingResults).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByText('Waiting for processor...')).toBeInTheDocument()
  })

  it('shows pending document processing suggestions and accepts them', async () => {
    const user = userEvent.setup()
    const {
      getDocuments,
      listDocumentProcessingResults,
      acceptDocumentProcessingResult,
    } = await import('../api/documents.js')
    const { getLicense } = await import('../api/licenses.js')
    const onUpdate = vi.fn()

    getDocuments.mockResolvedValue({ data: [], error: null })
    listDocumentProcessingResults
      .mockResolvedValueOnce({
        data: [{
          id: 4,
          status: 'pending',
          capabilityKey: 'licensetrack-ai',
          summary: 'Detected entitlement details.',
          suggestedFields: [{
            field: 'quantity',
            value: '25',
            confidence: 0.91,
            source: 'Page 1',
          }],
        }],
        error: null,
      })
      .mockResolvedValueOnce({ data: [], error: null })
    acceptDocumentProcessingResult.mockResolvedValueOnce({
      data: { appliedFields: ['quantity'] },
      error: null,
    })
    getLicense.mockResolvedValueOnce({
      data: { ...baseLicense, quantity: '25' },
      error: null,
    })

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^documents/i }))
    expect(await screen.findByText('Detected entitlement details.')).toBeInTheDocument()
    expect(screen.getByText('91%')).toBeInTheDocument()

    expect(screen.getByText('10')).toBeInTheDocument()
    expect(screen.getByText('25')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^accept selected/i }))

    await waitFor(() => {
      expect(acceptDocumentProcessingResult).toHaveBeenCalledWith(4, [0])
      expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({ quantity: '25' }))
    })
  })
})

describe('DetailPanel field editing', () => {
  it('saves full detail panel edits with blank date fields', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn()

    render(
      <DetailPanel
        {...baseProps}
        license={{ ...baseLicense, startDate: '', endDate: '' }}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    const descriptionInput = screen.getByLabelText('Software Description')
    await user.clear(descriptionInput)
    await user.type(descriptionInput, 'Panel Edited Suite')
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
        softwareDescription: 'Panel Edited Suite',
        startDate: '',
        endDate: '',
      }))
    })
  })

  it('saves a single field through the detail panel edit modal', async () => {
    const user = userEvent.setup()
    const { patchLicenseField } = await import('../api/licenses.js')
    patchLicenseField.mockResolvedValueOnce({
      data: { ...baseLicense, publisherName: 'Updated Publisher' },
      error: null,
    })
    const onUpdate = vi.fn()

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(await screen.findByRole('button', { name: /edit publisher/i }))
    const input = screen.getByDisplayValue('Acme Corp')
    fireEvent.change(input, { target: { value: 'Updated Publisher' } })
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(patchLicenseField).toHaveBeenCalledWith(1, 'publisherName', 'Updated Publisher')
    })
    expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      publisherName: 'Updated Publisher',
      documentCount: baseLicense.documentCount,
    }))
  })

  it('applies dependent fields returned by a single-field license type edit', async () => {
    const user = userEvent.setup()
    const { patchLicenseField } = await import('../api/licenses.js')
    patchLicenseField.mockResolvedValueOnce({
      data: {
        ...baseLicense,
        licenseType: 'perpetual',
        endDate: null,
        expirationStatus: 'perpetual',
        daysUntilExpiry: null,
      },
      error: null,
    })
    const onUpdate = vi.fn()

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(await screen.findByRole('button', { name: /edit license type/i }))
    await user.selectOptions(screen.getByRole('combobox'), 'perpetual')
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(patchLicenseField).toHaveBeenCalledWith(1, 'licenseType', 'perpetual')
    })
    expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      licenseType: 'perpetual',
      endDate: '',
      expirationStatus: 'perpetual',
    }))
  })

  it('edits a legacy request date from the key dates section', async () => {
    const user = userEvent.setup()
    const { patchLicenseField } = await import('../api/licenses.js')
    patchLicenseField.mockResolvedValueOnce({
      data: { ...baseLicense, requestDate: '2025-03-04T00:00:00' },
      error: null,
    })
    const onUpdate = vi.fn()

    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))
    await user.click(screen.getByRole('button', { name: /edit request date/i }))
    const input = document.querySelector('input[type="date"]')
    expect(input).not.toBeNull()
    // Set the date atomically — user.type() into <input type="date"> enters
    // segments character-by-character and can leave the controlled value empty.
    fireEvent.change(input, { target: { value: '2025-03-04' } })
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(patchLicenseField).toHaveBeenCalledWith(1, 'requestDate', '2025-03-04')
    })
    expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      requestDate: '2025-03-04T00:00:00',
    }))
  })

  it('edits repeatable invoice numbers from the key dates section', async () => {
    const user = userEvent.setup()
    const { updateLicense } = await import('../api/licenses.js')
    updateLicense.mockResolvedValueOnce({
      data: {
        ...baseLicense,
        invoiceNumber: 'INV-001',
        invoiceNumbers: ['INV-001', 'INV-002'],
      },
      error: null,
    })
    const onUpdate = vi.fn()

    render(
      <DetailPanel
        {...baseProps}
        license={{ ...baseLicense, invoiceNumbers: ['INV-001'] }}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))
    await user.click(screen.getByRole('button', { name: /add invoice number/i }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: /add invoice number/i }))
    const inputs = within(dialog).getAllByRole('textbox')
    await user.type(inputs[1], 'INV-002')
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => {
      expect(updateLicense).toHaveBeenCalledWith(1, {
        invoiceNumbers: ['INV-001', 'INV-002'],
      })
    })
    expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      invoiceNumber: 'INV-001',
      invoiceNumbers: ['INV-001', 'INV-002'],
    }))
  })
})

describe('DetailPanel renewal box dismiss and term chain', () => {
  const predecessor = { ...baseLicense, id: 1, renewedToId: 2, lifecycleStatus: null, expiration: { status: 'active', label: '10d' } }
  const successor = { ...baseLicense, id: 2, renewedFromId: 1, startDate: '2025-01-02', endDate: '2026-01-01', lifecycleStatus: null }
  const chain = [predecessor, successor]

  it('hides the renewal area until another license opens, and keeps the term chain', async () => {
    const { rerender } = render(<DetailPanel {...baseProps} license={successor} allLicenses={chain} />)

    expect(screen.getByText('Renewed From')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Hide renewal workflow' }))
    expect(screen.queryByText('Renewed From')).not.toBeInTheDocument()
    // The term chain lives in History, independent of the renewal area.
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    const termChainToggle = screen.getByRole('button', { name: /term chain \(2 terms\)/i })
    expect(termChainToggle).toHaveAttribute('aria-expanded', 'false')

    rerender(<QueryClientProvider client={new QueryClient()}><DetailPanel {...baseProps} license={predecessor} allLicenses={chain} /></QueryClientProvider>)
    expect(screen.getByRole('button', { name: 'Hide renewal workflow' })).toBeInTheDocument()
  })

  it('shows the renewal area again when the panel is reopened', () => {
    const { unmount } = render(<DetailPanel {...baseProps} license={successor} allLicenses={chain} />)
    fireEvent.click(screen.getByRole('button', { name: 'Hide renewal workflow' }))
    unmount()

    render(<DetailPanel {...baseProps} license={successor} allLicenses={chain} />)
    expect(screen.getByText('Renewed From')).toBeInTheDocument()
  })
})

describe('DetailPanel included support editing', () => {
  it('suggests a one-year period and saves support without a cost', async () => {
    const user = userEvent.setup()
    getMaintenanceForParent.mockResolvedValue({ data: [], error: null })
    getCoverageHistory.mockResolvedValue({ data: [], error: null })
    const saved = { ...baseLicense, id: 28, licenseType: 'freeware', maintenanceCoverage: 'included', maintenanceEndDate: '2027-07-24' }
    updateIncludedSupport.mockResolvedValue({ data: saved, error: null })
    const onUpdate = vi.fn()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        onUpdate={onUpdate}
        license={{
          ...baseLicense,
          id: 28,
          licenseType: 'freeware',
          startDate: '2026-07-25',
          endDate: null,
          maintenanceCoverage: 'included',
          maintenanceStartDate: null,
          maintenanceEndDate: null,
          maintenanceCost: null,
        }}
      />
    )

    await user.click(screen.getByText('Maintenance'))
    await user.click(screen.getByRole('button', { name: /edit maintenance/i }))

    const dialog = screen.getByRole('dialog', { name: 'Edit included maintenance' })
    expect(within(dialog).getByLabelText('Coverage Start')).toHaveValue('2026-07-25')
    expect(within(dialog).getByLabelText('Coverage End')).toHaveValue('2027-07-24')
    expect(within(dialog).queryByLabelText('Coverage')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Save maintenance' }))

    await waitFor(() => expect(updateIncludedSupport).toHaveBeenCalledWith(28, {
      maintenanceStartDate: '2026-07-25',
      maintenanceEndDate: '2027-07-24',
      maintenancePricingBasis: 'flat',
      maintenanceQuantity: null,
      maintenanceUnitPrice: null,
      maintenanceCost: null,
    }))
    expect(onUpdate).toHaveBeenCalledWith(28, saved)
  })

  it('free support hides the cost fields and the total support cost', async () => {
    const user = userEvent.setup()
    getMaintenanceForParent.mockResolvedValue({ data: [], error: null })
    getCoverageHistory.mockResolvedValue({ data: [], error: null })
    updateIncludedSupport.mockResolvedValue({ data: baseLicense, error: null })
    const freeLicense = {
      ...baseLicense,
      id: 29,
      licenseType: 'freeware',
      endDate: null,
      maintenanceCoverage: 'included',
      maintenanceStartDate: '2026-01-01',
      maintenanceEndDate: '2026-12-31',
      maintenancePricingBasis: 'free',
      maintenanceCost: '0',
    }
    render(<DetailPanel {...baseProps} user={{ id: 1, role: 'admin' }} license={freeLicense} />)

    await user.click(screen.getByText('Maintenance'))
    expect(screen.queryByText('Total Maintenance Cost (coverage period)')).not.toBeInTheDocument()
    expect(screen.getByText('Maintenance is free of charge.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /edit maintenance/i }))
    const dialog = screen.getByRole('dialog', { name: 'Edit included maintenance' })
    expect(within(dialog).getByLabelText('Pricing basis')).toHaveValue('free')
    expect(within(dialog).queryByLabelText(/total maintenance cost/i)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Save maintenance' }))

    await waitFor(() => expect(updateIncludedSupport).toHaveBeenCalledWith(29, expect.objectContaining({
      maintenancePricingBasis: 'free',
      maintenanceCost: null,
    })))
  })

  it('does not offer support editing for subscription licenses', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        license={{ ...baseLicense, licenseType: 'subscription', maintenanceCoverage: 'included' }}
      />
    )

    await user.click(screen.getByText('Maintenance'))

    expect(screen.queryByRole('button', { name: /edit maintenance/i })).not.toBeInTheDocument()
  })
})

describe('DetailPanel full edit form', () => {
  it('keeps every invoice number when saving', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, invoiceNumber: 'INV-1', invoiceNumbers: ['INV-1', 'INV-2', 'INV-3'] }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    expect(screen.getByLabelText('Primary invoice')).toHaveValue('INV-1')
    expect(screen.getAllByLabelText('Additional invoice').map((input) => input.value)).toEqual(['INV-2', 'INV-3'])
    fireEvent.change(screen.getByLabelText('Notes / Comments'), { target: { value: 'Only the notes changed' } })
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      invoiceNumbers: ['INV-1', 'INV-2', 'INV-3'],
    })))
    expect(onUpdate.mock.calls[0][1]).not.toHaveProperty('invoiceNumber')
  })

  const perpetualParent = { ...baseLicense, id: 42, licenseRef: 'LT-42', publisherName: 'Acme', softwareDescription: 'Suite', licenseType: 'perpetual', poNumber: 'PO-42' }

  it('changes a license into maintenance by choosing the license it covers in the same save', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
        license={{ ...baseLicense, licenseType: 'other', typeDescription: 'Misc' }}
        allLicenses={[baseLicense, perpetualParent]}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    await user.selectOptions(screen.getByLabelText('License Type'), 'maintenance')
    expect(screen.getByText('Maintenance for')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled()
    // The license being edited is never offered as its own parent.
    expect(screen.queryByRole('option', { name: /LT-2026-00001/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('option', { name: /LT-42/ }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({
      licenseType: 'maintenance',
      parentLicenseId: 42,
    })))
  })

  it('does not send parentLicenseId when the type is not changed to maintenance', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(<DetailPanel {...baseProps} user={{ id: 2, role: 'admin' }} onUpdate={onUpdate} allLicenses={[baseLicense, perpetualParent]} />)

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    await user.selectOptions(screen.getByLabelText('License Type'), 'maintenance')
    await user.click(screen.getByRole('option', { name: /LT-42/ }))
    await user.selectOptions(screen.getByLabelText('License Type'), 'saas')
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(onUpdate).toHaveBeenCalled())
    expect(onUpdate.mock.calls[0][1]).not.toHaveProperty('parentLicenseId')
  })

  it('disables the Maintenance type for a license that has active maintenance of its own', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={{ ...baseLicense, licenseType: 'perpetual', activeMaintenanceId: 77 }}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    const typeSelect = screen.getByLabelText('License Type')
    expect(within(typeSelect).getByRole('option', { name: 'Maintenance' })).toBeDisabled()
    expect(screen.getByText(/has active maintenance of its own; unlink it before changing the type to Maintenance/)).toBeInTheDocument()
  })

  it('does not offer Maintenance or Other in the inline license type edit, and says where to do it', async () => {
    const user = userEvent.setup()
    render(<DetailPanel {...baseProps} user={{ id: 2, role: 'admin' }} />)

    await user.click(await screen.findByRole('button', { name: /edit license type/i }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('option', { name: 'Maintenance' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('option', { name: 'Other' })).not.toBeInTheDocument()
    expect(within(dialog).getByText(/To change a license into Maintenance or Other, use Edit/i)).toBeInTheDocument()
  })

  const perpetualLicense = { ...baseLicense, licenseType: 'perpetual', endDate: '', maintenanceCoverage: 'unknown' }
  const maintenanceRecord = {
    ...baseLicense, id: 60, licenseRef: 'LT-60', licenseType: 'maintenance', publisherName: 'Acme',
    softwareDescription: 'Suite support', maintenanceParentIds: [],
  }

  it('offers a quick link to an existing maintenance record under Separately tracked, linked after the save', async () => {
    const user = userEvent.setup()
    const calls = []
    const onUpdate = vi.fn().mockImplementation(async () => { calls.push('update'); return true })
    linkMaintenanceToParent.mockImplementation(async () => { calls.push('link'); return { data: {}, error: null } })
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
        license={perpetualLicense}
        allLicenses={[perpetualLicense, { ...maintenanceRecord, isRetired: true }]}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    expect(screen.queryByText(/Link an existing maintenance record/)).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Maintenance Coverage'), 'separately_tracked')
    expect(screen.getByText('Link an existing maintenance record (optional)')).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /LT-60/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show', exact: true }))
    await user.click(screen.getByRole('option', { name: /LT-60/ }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(linkMaintenanceToParent).toHaveBeenCalledWith(1, 60))
    expect(calls).toEqual(['update', 'link'])
    expect(JSON.stringify(onUpdate.mock.calls[0][1])).not.toContain('60')
  })

  it('asks before quick-linking a maintenance record that already covers another license', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    linkMaintenanceToParent.mockResolvedValue({ data: {}, error: null })
    const other = { ...baseLicense, id: 2, licenseRef: 'LT-2', publisherName: 'Beta', softwareDescription: 'Tool', licenseType: 'oem' }
    const covering = { ...maintenanceRecord, maintenanceParentIds: [2] }
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
        license={perpetualLicense}
        allLicenses={[perpetualLicense, other, covering]}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    await user.selectOptions(screen.getByLabelText('Maintenance Coverage'), 'separately_tracked')
    await user.click(screen.getByRole('option', { name: /LT-60/ }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    const dialog = await screen.findByRole('dialog', { name: /cover one more license/i })
    expect(within(dialog).getByText('This maintenance record already covers LT-2 Beta / Tool. Also cover this license?')).toBeInTheDocument()
    expect(onUpdate).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: /also cover this license/i }))
    await waitFor(() => expect(linkMaintenanceToParent).toHaveBeenCalledWith(1, 60))
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  async function openCoverageEdit(user) {
    const button = screen.queryByRole('button', { name: /edit coverage/i })
    if (!button) await user.click(screen.getByText('Maintenance', { selector: '.dp-section-title, .dp-section-hdr *' }))
    await user.click(await screen.findByRole('button', { name: /edit coverage/i }))
    return screen.findByRole('dialog', { name: /maintenance coverage/i })
  }

  it('Edit coverage offers the same quick link under Separately tracked, linked after the coverage is saved', async () => {
    const user = userEvent.setup()
    const { patchLicenseField } = await import('../api/licenses.js')
    const calls = []
    patchLicenseField.mockImplementation(async () => {
      calls.push('patch')
      return { data: { ...perpetualLicense, maintenanceCoverage: 'separately_tracked' }, error: null }
    })
    linkMaintenanceToParent.mockImplementation(async () => { calls.push('link'); return { data: {}, error: null } })
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        onUpdate={onUpdate}
        license={perpetualLicense}
        allLicenses={[perpetualLicense, maintenanceRecord]}
      />
    )

    const dialog = await openCoverageEdit(user)
    expect(within(dialog).queryByText(/Link an existing maintenance record/)).not.toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Maintenance Coverage'), 'separately_tracked')
    expect(within(dialog).getByText('Link an existing maintenance record (optional)')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('option', { name: /LT-60/ }))
    await user.click(within(dialog).getByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(linkMaintenanceToParent).toHaveBeenCalledWith(1, 60))
    expect(patchLicenseField).toHaveBeenCalledWith(1, 'maintenanceCoverage', 'separately_tracked')
    expect(calls).toEqual(['patch', 'link'])
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /maintenance coverage/i })).not.toBeInTheDocument())
  })

  it('Edit coverage asks before quick-linking a record that already covers another license', async () => {
    const user = userEvent.setup()
    const { patchLicenseField } = await import('../api/licenses.js')
    patchLicenseField.mockResolvedValue({ data: { ...perpetualLicense, maintenanceCoverage: 'separately_tracked' }, error: null })
    linkMaintenanceToParent.mockResolvedValue({ data: {}, error: null })
    const other = { ...baseLicense, id: 2, licenseRef: 'LT-2', publisherName: 'Beta', softwareDescription: 'Tool', licenseType: 'oem' }
    const covering = { ...maintenanceRecord, maintenanceParentIds: [2] }
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={perpetualLicense}
        allLicenses={[perpetualLicense, other, covering]}
      />
    )

    const dialog = await openCoverageEdit(user)
    await user.selectOptions(within(dialog).getByLabelText('Maintenance Coverage'), 'separately_tracked')
    await user.click(within(dialog).getByRole('option', { name: /LT-60/ }))
    await user.click(within(dialog).getByRole('button', { name: /^save$/i }))

    const confirm = await screen.findByRole('dialog', { name: /cover one more license/i })
    expect(patchLicenseField).not.toHaveBeenCalled()
    await user.click(within(confirm).getByRole('button', { name: /also cover this license/i }))
    await waitFor(() => expect(linkMaintenanceToParent).toHaveBeenCalledWith(1, 60))
    expect(patchLicenseField).toHaveBeenCalledTimes(1)
  })

  it('Edit coverage without a quick link only saves the coverage', async () => {
    const user = userEvent.setup()
    const { patchLicenseField } = await import('../api/licenses.js')
    patchLicenseField.mockResolvedValue({ data: { ...perpetualLicense, maintenanceCoverage: 'included' }, error: null })
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 2, role: 'admin' }}
        license={perpetualLicense}
        allLicenses={[perpetualLicense, maintenanceRecord]}
      />
    )

    const dialog = await openCoverageEdit(user)
    await user.selectOptions(within(dialog).getByLabelText('Maintenance Coverage'), 'included')
    expect(within(dialog).queryByText(/Link an existing maintenance record/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(patchLicenseField).toHaveBeenCalledWith(1, 'maintenanceCoverage', 'included'))
    expect(linkMaintenanceToParent).not.toHaveBeenCalled()
  })
})

describe('DetailPanel PO line number', () => {
  it('shows the line number in the PO # label and keeps the value to the PO number', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        license={{ ...baseLicense, poNumber: '4500123', poLineNumber: 3 }}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))
    const label = screen.getByText(/^PO #/, { selector: '.dp-field-label' })
    expect(label).toHaveTextContent('PO # · LINE 3')
    expect(screen.getByText('4500123')).toBeInTheDocument()
  })

  it('shows only the PO # label when there is no PO number', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        license={{ ...baseLicense, poNumber: '', poLineNumber: null }}
      />
    )

    await user.click(screen.getByText('Key Dates & Contract'))
    expect(screen.getByText(/^PO #/, { selector: '.dp-field-label' }).textContent.trim()).toBe('PO #')
  })

  it('warns that the line number may change only after the PO number is edited', async () => {
    const user = userEvent.setup()
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        license={{ ...baseLicense, poNumber: 'PO-001', poLineNumber: 2 }}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    expect(screen.queryByText(/line number may change/i)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('PO #'), { target: { value: 'PO-002' } })
    expect(screen.getByText(/line number may change/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/PO line/i)).not.toBeInTheDocument()
  })
})


describe('DetailPanel full edit Line Total', () => {
  it('shows a calculated Line Total instead of an input and sends no stored total', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(
      <DetailPanel
        {...baseProps}
        user={{ id: 1, role: 'admin' }}
        license={{ ...baseLicense, quantity: '4', unitPrice: '25', totalPoPrice: '9999' }}
        onUpdate={onUpdate}
      />
    )

    await user.click(screen.getByRole('button', { name: /^edit$/i }))

    expect(screen.queryByRole('textbox', { name: 'Line Total' })).not.toBeInTheDocument()
    expect(screen.getByText('Line Total')).toBeInTheDocument()
    expect(screen.getByText(/100\.00/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(onUpdate).toHaveBeenCalled())
    expect(onUpdate.mock.calls[0][1]).not.toHaveProperty('totalPoPrice')
  })
})

describe('DetailPanel leaving the full edit form', () => {
  const licenseA = { ...baseLicense, id: 1, softwareDescription: 'Widget Pro', notes: 'Notes of A' }
  const licenseB = { ...baseLicense, id: 2, licenseRef: 'LT-2026-00002', publisherName: 'Other Corp', softwareDescription: 'Gadget Max', notes: 'Notes of B' }
  const byId = { 1: licenseA, 2: licenseB }
  let navigation

  // The panel under the app's real selection and page state, as on the Licenses page.
  function Harness({ onUpdate }) {
    navigation = useAppNavigation({ currentUser: { id: 2, role: 'admin' }, setUserSettings: () => {} })
    const selected = byId[navigation.selectedId]
    return (
      <>
        <button onClick={() => navigation.handleSetSelectedId(2)}>Row B</button>
        <button onClick={() => navigation.handleSetPage('reports')}>Reports</button>
        <div data-testid="page">{navigation.page}</div>
        {selected && (
          <DetailPanel
            {...baseProps}
            user={{ id: 2, role: 'admin' }}
            license={selected}
            allLicenses={[licenseA, licenseB]}
            onUpdate={onUpdate}
            onClose={() => navigation.handleSetSelectedId(null)}
            onNavigate={navigation.handleSetSelectedId}
            onRegisterLeaveGuard={navigation.handleRegisterLeaveGuard}
          />
        )}
      </>
    )
  }

  async function openEditOnA({ dirty }) {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    render(<Harness onUpdate={onUpdate} />)
    act(() => navigation.handleSetSelectedId(1))
    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    if (dirty) fireEvent.change(screen.getByLabelText('Notes / Comments'), { target: { value: 'Typed on A' } })
    return { user, onUpdate }
  }

  const discardDialog = () => screen.queryByRole('dialog', { name: 'Discard unsaved changes?' })

  it('asks before switching to another license and never saves the edits onto it', async () => {
    const { user, onUpdate } = await openEditOnA({ dirty: true })

    await user.click(screen.getByRole('button', { name: 'Row B' }))

    expect(discardDialog()).toBeInTheDocument()
    expect(navigation.selectedId).toBe(1)

    await user.click(screen.getByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(navigation.selectedId).toBe(2))
    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument()
    expect(screen.getByText('Gadget Max')).toBeInTheDocument()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('keeps the edit open with its values when the user chooses to keep editing', async () => {
    const { user, onUpdate } = await openEditOnA({ dirty: true })

    await user.click(screen.getByRole('button', { name: 'Row B' }))
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))

    expect(navigation.selectedId).toBe(1)
    expect(screen.getByLabelText('Notes / Comments')).toHaveValue('Typed on A')
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(1, expect.objectContaining({ notes: 'Typed on A' })))
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('switches without asking when nothing was changed, and closes the form', async () => {
    const { user, onUpdate } = await openEditOnA({ dirty: false })

    await user.click(screen.getByRole('button', { name: 'Row B' }))

    expect(discardDialog()).not.toBeInTheDocument()
    expect(navigation.selectedId).toBe(2)
    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('asks before Cancel discards changes', async () => {
    const { user } = await openEditOnA({ dirty: true })

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(discardDialog()).toBeInTheDocument()
    expect(screen.getByLabelText('Notes / Comments')).toHaveValue('Typed on A')

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument()
    expect(navigation.selectedId).toBe(1)
  })

  it('cancels a clean edit without asking', async () => {
    const { user } = await openEditOnA({ dirty: false })

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(discardDialog()).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument()
  })

  it('closes the panel on Escape when nothing is being edited', async () => {
    render(<Harness onUpdate={vi.fn()} />)
    act(() => navigation.handleSetSelectedId(1))

    fireEvent.keyDown(document.body, { key: 'Escape' })

    await waitFor(() => expect(navigation.selectedId).toBeNull())
  })

  it('asks before Escape discards changes, and a second Escape keeps editing', async () => {
    const { user } = await openEditOnA({ dirty: true })

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(discardDialog()).toBeInTheDocument()
    expect(navigation.selectedId).toBe(1)

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(discardDialog()).not.toBeInTheDocument()
    expect(navigation.selectedId).toBe(1)
    expect(screen.getByLabelText('Notes / Comments')).toHaveValue('Typed on A')

    fireEvent.keyDown(document.body, { key: 'Escape' })
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(navigation.selectedId).toBeNull())
  })

  it('leaves the panel open when Escape closes a dialog on top of it', async () => {
    const user = userEvent.setup()
    render(<Harness onUpdate={vi.fn()} />)
    act(() => navigation.handleSetSelectedId(1))
    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    fireEvent.change(screen.getByLabelText('Notes / Comments'), { target: { value: 'Typed on A' } })
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(discardDialog()).toBeInTheDocument()

    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(discardDialog()).not.toBeInTheDocument()
    expect(navigation.selectedId).toBe(1)
    expect(screen.getByRole('button', { name: /save changes/i })).toBeInTheDocument()
  })

  it('asks before the close button discards changes', async () => {
    const { user } = await openEditOnA({ dirty: true })

    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(discardDialog()).toBeInTheDocument()
    expect(navigation.selectedId).toBe(1)

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(navigation.selectedId).toBeNull())
  })

  it('asks before leaving the page with unsaved changes', async () => {
    const { user } = await openEditOnA({ dirty: true })

    await user.click(screen.getByRole('button', { name: 'Reports' }))
    expect(discardDialog()).toBeInTheDocument()
    expect(screen.getByTestId('page')).toHaveTextContent('licenses')

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.getByTestId('page')).toHaveTextContent('reports'))
  })

  it('does not save onto another license when the selection changes without the guard', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(true)
    const props = { ...baseProps, user: { id: 2, role: 'admin' }, allLicenses: [licenseA, licenseB], onUpdate }
    const view = render(<DetailPanel {...props} license={licenseA} />)
    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    fireEvent.change(screen.getByLabelText('Notes / Comments'), { target: { value: 'Typed on A' } })

    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <DetailPanel {...props} license={licenseB} />
      </QueryClientProvider>
    )

    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument()
    expect(onUpdate).not.toHaveBeenCalled()
  })
})

describe('DetailPanel remembered sections', () => {
  const sectionHeader = (key) => document.querySelector(`[aria-controls="dp-section-${key}"]`)

  beforeEach(() => {
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  it('reopens the sections the user left open', async () => {
    const user = userEvent.setup()
    const first = render(<DetailPanel {...baseProps} />)
    expect(sectionHeader('dates')).toHaveAttribute('aria-expanded', 'false')
    await user.click(sectionHeader('dates'))
    await user.click(sectionHeader('identity'))
    first.unmount()

    render(<DetailPanel {...baseProps} license={{ ...baseLicense, id: 5, licenseRef: 'LT-2026-00005' }} />)

    expect(sectionHeader('dates')).toHaveAttribute('aria-expanded', 'true')
    expect(sectionHeader('identity')).toHaveAttribute('aria-expanded', 'false')
  })

  it('does not apply one user’s sections to another user', async () => {
    const user = userEvent.setup()
    const first = render(<DetailPanel {...baseProps} />)
    await user.click(sectionHeader('dates'))
    first.unmount()

    render(<DetailPanel {...baseProps} user={{ id: 99, role: 'viewer' }} />)

    expect(sectionHeader('dates')).toHaveAttribute('aria-expanded', 'false')
  })

  it('still opens the section named in the link, next to the remembered ones', async () => {
    const user = userEvent.setup()
    const first = render(<DetailPanel {...baseProps} />)
    await user.click(sectionHeader('dates'))
    first.unmount()

    window.history.replaceState(null, '', '/licenses/1#documents')
    render(<DetailPanel {...baseProps} />)

    await waitFor(() => expect(sectionHeader('documents')).toHaveAttribute('aria-expanded', 'true'))
    expect(sectionHeader('dates')).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('DetailPanel copy buttons', () => {
  let writeText
  const refLicense = {
    ...baseLicense,
    externalRef: 'ERP-4411',
    invoiceNumber: 'INV-001',
    invoiceNumbers: ['INV-001', 'INV-002'],
  }

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue()
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } })
  })

  afterEach(() => {
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined })
  })

  async function copy(name) {
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    return writeText.mock.calls.at(-1)[0]
  }

  it('copies the LT reference and confirms it', async () => {
    render(<DetailPanel {...baseProps} license={refLicense} />)

    expect(await copy('Copy LT reference')).toBe('LT-2026-00001')
    expect(await screen.findByText('LT reference copied')).toBeInTheDocument()
  })

  it('copies the external reference', async () => {
    render(<DetailPanel {...baseProps} license={refLicense} />)

    expect(await copy('Copy external reference')).toBe('ERP-4411')
  })

  it('copies the PO number, contract number and invoice numbers', async () => {
    render(<DetailPanel {...baseProps} license={refLicense} />)
    fireEvent.click(screen.getByText('Key Dates & Contract'))

    expect(await copy('Copy PO number')).toBe('PO-001')
    expect(await copy('Copy contract number')).toBe('C-001')
    expect(await copy('Copy invoice numbers')).toBe('INV-001, INV-002')
    expect(await screen.findByText('2 invoice numbers copied')).toBeInTheDocument()
  })

  it('offers no copy button for an empty value', () => {
    render(<DetailPanel {...baseProps} license={{ ...baseLicense, poNumber: '', contractNumber: '', invoiceNumber: '', invoiceNumbers: [] }} />)
    fireEvent.click(screen.getByText('Key Dates & Contract'))

    expect(screen.queryByRole('button', { name: 'Copy PO number' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy contract number' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy invoice numbers' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy external reference' })).not.toBeInTheDocument()
  })

  it('copies a link to the license by its LT reference', async () => {
    render(<DetailPanel {...baseProps} license={refLicense} />)

    expect(await copy('Copy link')).toBe(`${window.location.origin}/licenses/LT-2026-00001`)
    expect(await screen.findByText('Link copied')).toBeInTheDocument()
  })

  it('says so when copying is not possible', async () => {
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined })
    render(<DetailPanel {...baseProps} license={refLicense} />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy LT reference' }))

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Could not copy')
  })
})
