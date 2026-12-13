# Architecture Notes

This document records the current architecture conventions. It is not a full design specification; it is a short map for maintainers so future changes do not drift back into duplicated page and route logic.

## Release Identity

Release identity comes from `backend/app/version.py` and
`frontend/src/version.js`, with matching package and deployment versions.
`frontend/build/buildMetadata.js` derives the sidebar build label: matching
release tags show the version; other Git builds show the branch, commit and
dirty state. Builds without Git metadata use the version unless explicit
`LT_BUILD_REF` and `LT_BUILD_SHA` metadata is supplied.

## Frontend Runtime Baseline

The frontend runtime baseline is React 19 and ReactDOM 19. `frontend/src/main.jsx`
uses `createRoot`, the Vite React plugin supplies the modern JSX transform, and
development runs under `StrictMode`. Keep direct React integrations on versions
whose peer ranges include React 19, and preserve npm 10 compatibility when the
lockfile changes. Do not use `--force` or `--legacy-peer-deps` to hide an
incompatible dependency tree.

Frontend tests use React Testing Library. When component state is loaded by
independent effects or lazy imports, wait for the specific user-visible state
the test needs instead of assuming that an earlier parent render flushed all
descendant work.

## Frontend Data Flow

Server state is managed with TanStack Query.

- Query keys are centralized in `frontend/src/queryKeys.js`.
- Repeated invalidation groups live in `frontend/src/queryInvalidation.js`.
- Pages should prefer `useQuery`, `queryClient.invalidateQueries`, and `queryClient.setQueryData` over local reload-key state.
- Single-page UI state, filters, selected IDs, draft form state, and local modal state remain ordinary React state.

When a mutation affects multiple domains, prefer a named invalidation helper once the same group appears more than once. Keep optimistic cache updates local when they are simple and well-tested.

## Frontend Application And Shared Workflow Boundaries

`App.jsx` owns the authenticated application shell, top-level modal state, and
cross-page composition. `AppRouter.jsx` owns page selection, role/capability
gates, and route rendering. Keep page authorization and route selection out of
`App.jsx`, and do not move domain workflows back into either shell.

Direct license creation is coordinated by
`frontend/src/hooks/useLicenseCreation.js`. It owns batch payload construction,
the atomic create request, optional post-commit attachment handling, navigation,
and affected-query invalidation. License registry update, patch, delete, and
renewal actions remain in `components/pages/licenses/useLicenseActions.js`.

Cross-domain query invalidation groups live only in
`frontend/src/queryInvalidation.js`. Authentication-aware browser downloads use
`frontend/src/api/download.js`; domain API modules provide only their endpoint,
filename, and fallback error. Do not recreate anchor/blob handling in feature
components or API modules.

Registry column defaults are derived from the frontend column catalog in
`components/pages/licenses/licenseColumns.js` and merged with persisted values
by `useAppSettings.js`. The backend stores explicit user settings as JSON but
does not own or duplicate the presentation catalog.

## LicensesPage Sub-Module Pattern

The shared domain owners below are reused across registry, detail, procurement
and report surfaces. Keep calculations and eligibility in these modules; pages
and dialogs consume their results.

| Module | Owns |
|--------|------|
| `frontend/src/utils/lineAmount.js` | Canonical line amount as quantity × unit price, and unit-price derivation from an entered line total |
| `frontend/src/utils/procurementIdentity.js` (`getProcurementBreakdown`) | Purchase-line sum, one manual PO total per financial group, and currency-specific reconciliation; never spread overrides across license lines |
| `frontend/src/components/pages/licenses/registryGrouping.js` | Registry group construction and summaries for the supported group modes; currency-separated line and PO totals |
| `frontend/src/utils/termRelationship.js` (`termLinkBlock`) | Pure term-link compatibility and date-order blocking used by existing-record and procurement term links |
| `frontend/src/utils/maintenanceLinking.js` (`maintenanceLinkCandidates`) | Existing-maintenance eligibility, active-link exclusion, searchable option formatting, and visible/hidden candidate groups shared by create/link, coverage and full edit |
| `frontend/src/components/licenses/MaintenanceQuickLinkField.jsx` | Optional existing-maintenance selection and revealing hidden records in coverage and full edit; presentation delegates to `components/ui/LinkPicker.jsx` |
| `backend/app/services/upload_policy.py` | Configured upload extensions and the upload-types response contract; upload validation remains enforced by routes, middleware and storage |
| `frontend/src/hooks/useUploadAccept.js` | Upload accept values derived from the server policy; document inputs consume this hook rather than copying extension lists |

Maintenance candidate formatting remains in the shared linking utility. Add
Maintenance composes the same candidate groups with its existing end-date sort;
the quick-link field owns only selection and hidden-record disclosure state.

`LicensesPage.jsx` is a composition layer. Its responsibilities are split across sub-modules in `frontend/src/components/pages/licenses/`:

| Module | Owns |
|--------|------|
| `useLicensesPageData.js` | Server data fetching (licenses, stats, sourcing, contracts, custom fields) |
| `useLicenseActions.js` | Registry mutation handlers (update, single-field patch, delete, renewal, bulk delete) |
| `useLicenseTableState.js` | All table UI state (search, filters, sort, selection, pagination) |
| `LicenseTable.jsx` | Table rendering, virtualizer, inline edit mode handoff, capability-gated column drag/sort/hide, pagination |
| `LicenseToolbar.jsx` | Search, saved views dropdown, Current View / Full Data / localized Current View CSV exports, inline edit, filter/stats/full-view toggles |
| `LicenseStatusFilter.jsx` | Status chip filters with complete↔incomplete mutual exclusivity |
| `LicenseAttentionPanel.jsx` | Expiring/expired attention banner |
| `LicenseBulkActions.jsx` | Bulk delete confirmation dialog |
| `licenseColumns.js` | Shared Registry column catalog: user-facing static fields, visibility groups and defaults, custom-field column assembly, saved ordering helpers, and Full Data export selection |
| `exportFilteredCsv.js` | Registry CSV export assembly: selected columns in supplied order, canonical ISO values by default, localized Current View formatting when requested, stable custom-field keys for Full Data round-trips, custom-field values, and spreadsheet-formula escaping |

`LicensesPage.jsx` computes derived values (`activeColumns`, `visList`, `attentionItems`, `allFilteredSelected`) and wires navigation props through to `DetailPanel`. It also owns the inline edit mode toggle because that mode coordinates toolbar state, table row behavior, and detail-panel selection. Inline edits use the single-field patch path in `useLicenseActions.js`; computed columns, document counts, custom fields, and workflow actions stay outside the table editing surface. Registry sort accessors live in `frontend/src/utils/sort.js`; headers must use `hasSortAccessor` rather than advertising sort behavior for unsupported columns, and typed custom-field sort/filter values must use the loaded definition and value maps. The `onStatsChange` effect that feeds the sidebar portfolio widget remains in `LicensesPage` because it depends on both the filtered stats and navigation callbacks that live at page level.

## DetailPanel Sub-Module Pattern

The sidebar Portfolio Overview uses portfolio-wide counts independent of registry
filters. Coverage rows separate Active (including perpetual, excluding Expiring),
Upcoming, Expiring, and Expired. Renewal in progress and Retirement scheduled are
overlapping license-record flags; they do not remove records from coverage counts.
Renewed, Retired, and Legacy are historical record counts. Pending purchase orders
remain a separate order count on the Pending Orders navigation badge.

`DetailPanel.jsx` is a composition shell. Its responsibilities are split across sub-modules in `frontend/src/components/licenses/detail/`:

| Module | Owns |
|--------|------|
| `useRenewalPanelModel.js` | PO-sibling detection and bundle count derivation for renewal workflow |
| `DetailSectionHeader.jsx` | Shared collapsible section header button with chevron |
| `CustomFieldRows.jsx` | Shared custom field row renderer used by all sections |
| `IdentitySection.jsx` | Publisher, description, badge row, parent/maintenance navigation, maintenance expiry and legacy-unlinked alerts |
| `RenewalWorkflowSection.jsx` | All renewal lifecycle state boxes (expiring, pending, renewed, draft, consolidated), plus existing-successor link/unlink actions |
| `ExistingSuccessorModal.jsx` | Same-publisher Active/Upcoming successor selection, date-gap/overlap disclosure, and existing-purchase renewal confirmation |
| `ContractDatesSection.jsx` | Start/end/notice dates, notice handled action/status, editable request/purchase procurement milestones, contract #, PO #, invoice #, contract record link |
| `MaintenanceSection.jsx` | Maintenance coverage dates, linked maintenance children, add/disable maintenance actions |
| `HistorySection.jsx` | Read-only License Record ID, creator account label, license-row creation and last-update timestamps, plus procurement-trail links to source sourcing and pending-order records |
| `CommercialSection.jsx` | License type, metric, purchase/effective quantity, SKU, pricing, currency |
| `PeopleSection.jsx` | Supplier, cost centre, supplier contact link, budget owner, secondary contacts |
| `EmailSupplierAction.jsx` | Bottom Email Supplier action and same-PO/same-publisher scope prompt; mailto bodies come from `utils/licenseEmailLinks.js` |
| `DocumentsSection.jsx` | License/procurement document display, upload/download/delete/preview controls, and integration-backed document action buttons |
| `SuggestionReviewCard.jsx` | Shared selected-field review UI for document-processing and Official Extension suggestions |
| `PluginSuggestionsSection.jsx` | Official Extension suggestion list and target-specific review metadata, composed through `SuggestionReviewCard` |
| `CompletenessFlagsSection.jsx` | Completeness checklist and retired/legacy/exempt toggles |
| `NotesSection.jsx` | Notes display; also exports `CatchallCustomFieldsSection` for unassigned custom fields |

`DetailPanel.jsx` calls `useDetailPanelState` for all state and handlers, then wires props through to section components and mounts modals (`FieldEditModal`, `MaintenanceCreateModal`, `LegacyMaintenanceLinkModal`, `ExistingSuccessorModal`, `ConfirmDialog`). `MaintenanceCreateModal` owns the License Details create-new/link-existing maintenance workflow, including the compact searchable existing-maintenance picker. `LegacyMaintenanceLinkModal` is the focused recovery path for an imported parentless maintenance record; a successful link clears the exception through the normal backend maintenance workflow. `ExistingSuccessorModal` is the uncommon alternate renewal-completion path for an already-purchased same-publisher successor. No domain logic or rendering logic belongs in the shell.

Document actions are part of the core-rendered integration surface. `DocumentsSection.jsx` should render actions from `useLicenseDocuments`; it should not hard-code plugin names or assume AI processing specifically. Action availability is determined by the backend from registered integration capabilities and active webhook subscribers. This is not runtime frontend plugin loading.

License-document PDF preview is coordinated at `LicensesPage.jsx` level through
`useDocumentPreview.js` and `DocumentPreviewPane.jsx` so the preview can replace
the registry area while the selected license detail panel remains mounted and
usable. `useLicenseDocuments.js` gates preview eligibility with
`utils/documentPreview.js` and continues to use authenticated API download
helpers rather than direct browser navigation. The shared rendering surface is
`components/ui/DocumentPreviewPanel.jsx`; staged uploads use
`useLocalDocumentPreview.js` and `LocalDocumentPreviewPanel.jsx` for native
PDF, image, and plain-text previews with object-URL cleanup. The shared procurement
workspace renders its preview outside the collapsible document-list controls so
collapsing those controls preserves the selected file and expanded-preview state.
Modal owners retain their form and upload state and only compose that shared
presentation.

## RenewalWorkbenchPage Sub-Module Pattern

`RenewalWorkbenchPage.jsx` is a composition layer. Its responsibilities are split across sub-modules in `frontend/src/components/pages/renewals/`:

| Module | Owns |
|--------|------|
| `workbenchRules.js` | Pure domain: view options, status/risk/severity constants, view count computation, priority sort, risk flag ordering, `getPrimaryAction`, `rowTone`, `includesSearch` |
| `workbenchColumns.js` | Column definitions, custom field discovery and deduplication, visibility resolution (with legacy-id fallback), `renderCustomFieldDisplay`, `formatDate` (delegates to `utils/formatting.js`, accepts `userSettings` for locale-aware date display) |
| `RenewalWorkbenchTable.jsx` | Table and cell rendering; receives `visibleColumns`, `visibleRows`, `userSettings`, permissions, and handlers as props; threads `userSettings` through `renderCell` for locale-aware date and custom field display |
| `RenewalWorkbenchToolbar.jsx` | Search input, view chip strip, column picker; owns `columnsOpen` state and outside-click dismiss |

`RenewalWorkbenchPage.jsx` runs queries, manages page-level state (`view`, `search`, `startingId`), persists column visibility via `updateSettings`, and composes the four sub-modules. It derives renewal bundle membership from the complete workbench response, not the filtered or currently visible rows; bundles still require matching PO text, the same end date, and ordinary renewal eligibility. The frontend compares PO strings exactly; backend batch initiation trims surrounding whitespace. Neither uses the case-folded financial PO identity. No domain logic or rendering logic belongs in the shell.

## Procurement Page Sub-Module Pattern

The procurement pipeline is split across the sourcing and pending-order pages. Keep page shells focused on state, API mutation handlers, and modal orchestration; move large render-only surfaces or isolated workflows into sub-modules.

### SourcingPage

`SourcingPage.jsx` is a composition layer. Its responsibilities are split across sub-modules in `frontend/src/components/pages/sourcing/`:

| Module | Owns |
|--------|------|
| `SourcingTable.jsx` | Parent sourcing request rows, quote evidence indicators, expandable license-line rows, search box, merge-selected action, sortable sourcing table, primary Convert action, row action menu items, read-only history reference actions, child line actions, row badges, and inline-edit mode wiring for open requests/lines |
| `MergeSourcingModal.jsx` | Merge confirmation UI, selected item summary, final merged quantity input |
| `CotermSuggestionBanner.jsx` | Coterm renewal opportunity banner and select-group action |
| `SourcingToast.jsx` | Page-local success/error toast presentation |
| `components/procurement/SourcingRequestEditModal.jsx` | Atomic request-level editing for supplier/contact/notes and all eligible open lines, composed with `SourcingRequestLineEditor`; converted/cancelled lines remain read-only |
| `components/procurement/SourcingItemModal.jsx` | New-request and line-entry form shell, including local pre-save PDF/image/text quote preview |
| `components/procurement/ProcurementInlineEditCell.jsx` | Shared click-to-edit field/cell mechanics, localized numeric parsing, reference pickers, and save/cancel keyboard behavior for sourcing and pending-order tables |
| `utils/sourcingItemFormModel.js` | Sourcing defaults plus primary, additional-line, edit, and maintenance-companion payload normalization |
| `useSourcingPageData.js` | TanStack Query setup for active and historical sourcing requests plus license context load for coterm detection |
| `useSourcingActions.js` | Create/update/delete/convert/export mutation handlers and cross-page invalidation callbacks |
| `useSourcingMerge.js` | Selected-for-merge state, merge quantity, merge submit lifecycle |
| `useSourcingQuotes.js` | Quote upload file input state, quote upload, quote download, and quote delete |

`SourcingPage.jsx` owns page composition, active and history sort/search/pagination state, highlighted row state, modal open/close state, and wiring between the hooks and presentation components. The history table is a read-only second table used for converted and cancelled sourcing requests; document evidence actions remain available through row action menus when permitted. Coterm grouping remains in `frontend/src/hooks/useCotermDetection.js`.

### PendingOrdersPage

`PendingOrdersPage.jsx` delegates server data and cross-page invalidation to `frontend/src/components/pages/usePendingOrdersData.js`.

| Module | Owns |
|--------|------|
| `usePendingOrdersData.js` | Active and historical pending-order queries, shared licenses query context, create/update/delete/convert/batch-convert/add/update/delete-item handlers, parent/line inline-field saves, purchase-order document upload/download/delete, sourcing quote download/delete/preview from pending-order context, CSV export, related query invalidation |
| `PendingOrdersPage.jsx` | Active and history search/sort/pagination/expanded-row state, highlight and inline-edit mode state, table rendering, modal orchestration, conversion prefill builder, pending line-item edit/delete confirmation wiring |
| `pendingOrders/PendingOrdersTable.jsx` | Pending-order parent rows, PO and carried-forward quote evidence indicators, expanded line-item rows, primary Convert action, row action menu items, read-only history reference actions, inline editing for eligible parent/line fields, line-item quote preview/download actions, and status badges |
| `pendingOrders/usePendingOrderQuotePreview.js` | Authenticated carried-forward quote preview lifecycle and object-URL cleanup |

Keep new pending-order API handlers in `usePendingOrdersData.js` unless they are purely local UI actions.

Shared procurement history pagination is implemented by
`frontend/src/components/procurement/ProcurementTablePagination.jsx`; keep page
state in the owning page and the footer rendering in the table composition.

The procurement history and trail linking contract is captured in
`docs/maintainer/procurement-history-trail.md`. Keep those links based on stored
ids and relationships, not PO-number text matching.

## Procurement Conversion Components

Batch pending-order conversion is decomposed so `ConvertAllModal.jsx` remains the shell for the form array and submit lifecycle:

| Module | Owns |
|--------|------|
| `frontend/src/utils/buildConvertItemDefaults.js` | Pure default-value construction for one form item per sourcing row |
| `frontend/src/components/procurement/ConvertItemForm.jsx` | Single conversion item card, local expand/collapse, price display state, item readiness helper, maintenance parent picker wiring |
| `frontend/src/components/procurement/ParentLicensePicker.jsx` | Explicit maintenance/support parent selection for existing perpetual/OEM/freeware licenses and eligible same-conversion parent rows |
| `frontend/src/components/procurement/DocumentStagingWorkspace.jsx` | Shared categorized attachment selection, stored/local preview UI, Shared/Single scope controls, and per-license targeting |
| `frontend/src/components/procurement/useStagedDocumentAttachments.js` | Staged attachment, category-scope, target, and reset state shared by direct creation and conversion modals |
`ConvertAllModal.jsx` owns the batch-level copy action for shared PO fields. The action copies PO number, procurement reference, contract number, invoice number, contact email, supplier, cost centre, currency, and budget owner email from the first conversion item into the remaining items. Do not reintroduce per-item price formatting, readiness checks, or default-value construction into `ConvertAllModal.jsx`.

Single pending-order conversion is similarly decomposed:

| Module | Owns |
|--------|------|
| `frontend/src/components/procurement/ConvertPendingOrderModal.jsx` | Modal shell, React Hook Form binding, save lifecycle, and field layout |
| `frontend/src/components/procurement/buildPendingOrderConversionPayload.js` | Pure conversion payload construction, date normalization, numeric parsing, SaaS portal URL rule, maintenance parent IDs |
| `frontend/src/components/procurement/PendingOrderInvoiceField.jsx` | Invoice file input presentation and selected-file display |

Do not put payload normalization or invoice-file display logic back into `ConvertPendingOrderModal.jsx`.

Pending orders may be created before the formal PO number exists by using a
procurement reference or only the generated pending-order id. Final conversion
to active licenses must still require a real PO number; keep that invariant in
the pending-order conversion path rather than in sourcing conversion.

## ReportsPage Sub-Module Pattern

`ReportsPage.jsx` computes datasets and coordinates filters/export. Report presentation lives in `frontend/src/components/reports/`:

| Module | Owns |
|--------|------|
| `reportShared.jsx` | Shared collapsible report section shell, table search toolbar, empty state, sort header, legend, palette |
| `CostCentreDropdown.jsx` | Searchable, scrollable cost-centre filter dropdown |
| `CostForecastSection.jsx` | Budget forecast controls and forecast table/chart presentation |
| `PublisherBreakdownSection.jsx` | Publisher spend chart plus sortable publisher/supplier relationship table |
| `PortfolioBreakdownSection.jsx` | License type and billing metric breakdown presentation |
| `RenewalCalendarSection.jsx` | Renewal calendar chart/table presentation |
| `PerpetualMaintenanceSection.jsx` | Perpetual acquisition and included/separately tracked maintenance reconciliation |
| `PurchaseOrderSection.jsx` | Searchable per-PO override, line-value, and difference reconciliation |

`ReportsPage.jsx` fetches `GET /api/reports/detailed` through `frontend/src/api/reports.js`; the backend `reporting_service.py` owns filtering, Decimal calculations, eligibility, currency grouping, renewal events, and data-quality counts. The legacy `GET /api/reports/portfolio-stats` contract remains available for the portfolio chip and other consumers, with an additive canonical decimal-string field. The page normalizes report money strings at the API boundary for charts and presentation only, and never recomputes financial business rules from the license list. `singleCurrency` comes from the server baseline and chart sections suppress currency-dependent chart portions when multiple currencies are mixed. Grouped tables remain available. `ReportsPage.jsx` should not own section-specific sort state or large chart/table JSX.

Sections start collapsed and `ReportSections.jsx` persists expansion state in
session storage; table-specific search stays inside the owning report section.

Cost Overview keeps two separate spend meanings. Spend by License sums strict
line values (`quantity * unit_price`) for the attributable headline comparison.
Spend by PO Value groups records by procurement identity and currency, uses
`po_total_override` once when present, otherwise sums line values, and treats
PO-less records individually. The Difference is PO-value spend minus
license-line spend. Never replicate a PO override into publisher/vendor,
lifecycle, or forecast calculations because no line allocation exists. Preserve
currency grouping in all three totals. Pending-order and manual-bundle identities
take precedence over PO text, including when multiple groups reuse a PO number.

`backend/app/services/reporting_service.py` owns the detailed reconciliation
models. PO overrides are resolved by pending-order ID, procurement-bundle ID,
then normalized PO number and currency; records without an identity remain
individual rows. ReportsPage uses the server model; `frontend/src/demo/reportHelpers.js`
re-implements it for the in-browser demo only. Structured
CSV export is assembled by `report_export_service.py` from that same response.
`frontend/src/api/reports.js` owns detailed-report requests and converts the
server's canonical decimal strings to presentation numbers at the API boundary.

Date-only report values stay calendar-date based. The backend parses date query
parameters as `date` values before date-range and renewal-calendar comparisons,
so browser UTC offsets cannot move boundary dates into the previous day or
quarter. The structured full-report PDF is generated from the detailed report
model by `frontend/src/utils/pdfExport.js`; screenshot capture remains only for
the backwards-compatible single-section export API.

## Help Center Pattern

`HelpPage.jsx` is the in-app product documentation surface. It is intentionally a static, searchable help center rather than a user-editable wiki.

The Help entry point lives in `TopBar.jsx` as a top-right utility button. Do not add Help to the main top navigation beside Overview, Import, Reports, or Admin, and do not add it to the sidebar reference group. The top navigation is for primary work areas; the sidebar is for operational pipeline and reference data. Help cuts across all work areas and should remain a utility-level route.

`HelpPage.jsx` is the single source for its local article catalog and owns category filtering, search ranking, selected article state, and article rendering. Do not maintain a second article mirror under `docs/`. Keep the content user-facing and version-local: product workflows, feature behavior, caveats, troubleshooting, and glossary terms belong here. Deployment, compliance, release, security, and maintainer-only material should remain in repository or website documentation.

If Help content grows large enough to require external data loading, preserve the same product boundary: authenticated users should be able to access help in a self-hosted install without depending on a public website.

## ContractModal Sub-Module Pattern

`ContractModal.jsx` owns contract identity/edit state and wires the wide, responsive
detail modal. Contract information and document management occupy the independently
scrolling left pane; the authenticated PDF preview occupies the right pane and stacks
below on narrow screens. Folder and document management belongs in
`frontend/src/components/contracts/ContractDocumentsSection.jsx`, which owns document
fetch, upload/download/delete, folder CRUD, folder expansion, and related loading/error
states. `useContractDocumentPreview.js` owns preview fetching, selection changes, and
object-URL cleanup, while the modal composes the shared `DocumentPreviewPanel`.

Keep contract document collection and folder state out of `ContractModal.jsx`; only
cross-pane preview coordination belongs at the modal level.

## UsersPage Sub-Module Pattern

`UsersPage.jsx` owns user/departments loading, mutation handlers, edit drafts, delete/reset flows, and break-glass/admin-sensitive wiring. Presentation-only user management pieces live in `frontend/src/components/users/`:

| Module | Owns |
|--------|------|
| `NewUserForm.jsx` | Add-user form presentation, role/auth-provider controls, viewer department selector, download toggle, and local/OIDC password-field visibility |
| `ResetPasswordPanel.jsx` | Inline reset-password panel presentation for local users, including error text, temporary-password input, reset button, and cancel button |

Keep backend permission invariants in the API/services and page-level mutation wiring. Do not push admin safety rules into presentation components.

## CSV Import Hook Pattern

`useCSVImportState.js` is the composition hook for the CSV import page. It owns shared shell state such as step, source, selected file, drag/drop, loading, error state, and the declared import number/date formats defaulted from the user's settings. Flow-specific work is delegated:

| Module | Owns |
|--------|------|
| `useCSVImportPreview.js` | Native import preview data, warning summary exposure, row selection, skipped rows, duplicate warning counts, acknowledgement-aware confirm import, and the native `updateExisting` flag |
| `useCSVImportAnalysis.js` | External/mapped import analysis, native and existing-custom-field column decisions, admin-only custom-field creation, saved mappings, mapping preview/execute, acknowledgement-aware mapped execute, and the `updateExisting` flag (auto-armed when a `license_ref` column is matched) forwarded to preview/execute |

`CSVImportPage.jsx` should remain a UI shell that wires `useCSVImportState` into `UploadStep`, `MappingStep`, `PreviewStep`, and `DoneStep`.

The frontend forwards the same declared number/date formats through native preview/confirm and mapped preview/execute. The backend parses localized input only at that boundary: quantity, quantity per unit, effective quantity, price, and mapped custom currency values become canonical decimal strings; dates accept ISO or the declared date format. Far-future end dates such as 2099 import as perpetual records instead of row errors. Unreadable values are left out and recorded as `skipped_values` (`import_/skipped_values.py`): they count toward the warning acknowledgement and become dated lines in the license notes; an unrecognised type or metric becomes `other` with the file's text as its description.

The backend is the source of truth for import warning summaries. Preview responses include `warningSummary`; execute/confirm requests must send `acknowledge_warnings=true` when that summary has acknowledgement-required warnings. The route rechecks the summary before writing so a stale or hand-built client cannot bypass the gate.

Both the native (`/preview`, `/confirm`) and mapped (`/preview-mapped`, `/execute`) flows support update-on-LT-Ref-match via the `update_existing` flag. The frontend auto-arms the option when a `license_ref` column is present and lets the user return to create-only behavior. `import_/license_matcher.py` resolves a row's `license_ref` to the current chain head (`is_retired = false AND renewed_to_id IS NULL`): exactly one match updates, none creates, two or more active heads is a row error. `annotate_update_targets` tags each row's `import_action` ("create"/"update") for preview counts and execution; `import_/import_update.py` patches only non-empty importable fields, leaves `license_type`/`license_ref`/chain-lifecycle/maintenance-mirror fields immutable, and re-resolves `contract_id` on a contract-number change. When a row will update, `duplicate_detection` suppresses its "license ref matches" warning. Preview responses carry `createCount`/`updateCount` and per-row `importAction`; confirm/execute responses add `updatedCount`.

Both write paths rebuild maintenance inference, update-target annotations, duplicate warnings, and the warning summary before applying the acknowledgement gate. Row writes use nested transactions so a database failure on one row is reported without poisoning the rest of the batch. An inferred maintenance parent must appear before its maintenance child in the file; skipping that parent cascades the skip to every same-file maintenance child that depends on it.

Import mapping presets are shared configuration. Editors may list and use presets; only admins may create, replace, rename, or delete them. The execute endpoint must not use its optional `mappingName` field to bypass that boundary.

Existing custom fields participate in both import paths. Native preview/confirm loads definitions and resolves headers by immutable `field_key` first and by normalized display name only when that name is unambiguous; native and ignored headers retain precedence. External analysis reports those same matches automatically, and unresolved columns may be assigned to an existing definition. Only admins may create definitions. Native and mapped values share `custom_fields_service` validation/upsert behavior, including skipped invalid values and nonblank-only patches during LT-Ref updates.

Native import, mapped analysis and registry export share the field catalog in
`backend/app/services/csv_fields.py`. It owns headers, aliases, ignored fields
and export selection; the frontend consumes its export header map. `Item` is
an alias for PO line number, not software description. External analysis may
receive several source columns that resemble the same native field. Stronger
header aliases keep precedence, and duplicate recognized columns are returned
as available mapping candidates instead of being hidden.

Native and mapped import fields should stay aligned with the current editable
license model. In addition to core commercial fields, CSV import supports
request date, purchase date, procurement reference, parent LT Ref, and
secondary contacts. Mapped imports allow multiple source columns to feed
secondary contacts so application-owner or technical-owner email columns can be
retained as renewal notification CC recipients. Purchase quantity remains the
commercial count used for cost calculations; quantity per unit is stored as the
native entitlement multiplier; and effective quantity is derived as purchase
quantity multiplied by quantity per unit. Flexera-style purchase type aliases
map software subscription, software maintenance, software baseline, software,
and service values onto the native `license_type` enum where unambiguous.
Flexera-style metric aliases map common user, device, core, processor,
concurrent, site, enterprise, custom, unknown, and other labels onto native
`license_metric` values. Boolean "includes maintenance/support" columns map to
`maintenance_coverage=included` when true-like and stay unset when false-like
or blank.
For perpetual, OEM, or freeware included-support imports, source start/end
dates are copied into maintenance coverage dates while the persisted license
`end_date` remains null for perpetual rows. When no explicit maintenance cost
column is present, import defaults support cost from the row line total and
adds a warning so operators can verify it is not the perpetual acquisition
value.

Included support on subscription and SaaS records is bundled into the
subscription itself. The backend derives maintenance start/end from license
start/end and derives maintenance cost from the line acquisition total in
`support_coverage_defaults.py`; procurement totals must not add that value a
second time. Separately tracked maintenance remains limited to perpetual, OEM,
and freeware/open-source parents and belongs in `maintenance_rules.py`, not in
inline route or form checks. CSV import creates at most one primary parent link
for each maintenance row. Import-time row overrides can resolve a maintenance
parent to an existing eligible license during preview/confirm; additional
shared maintenance links are explicit post-import actions from License Details.

CSV preview also carries a `referenceSummary` for publisher, supplier, and
cost-centre candidates. `services/import_/reference_resolution.py` owns
candidate grouping, exact/alias/inactive resolution, override validation, and
execute-time revalidation. Preview is read-only: reference records are created
inside the row write transaction only for rows that succeed. `PreviewStep.jsx`
owns the collapsible review UI, bulk duplicate decisions, temporary column
visibility, searchable maintenance-parent remediation, and the explicit
`import_legacy_unlinked` exception for maintenance create rows whose original
parent is unavailable. That exception is acknowledgement-gated, cannot be used
to unlink an update target, and is the only import path allowed to persist
`is_legacy_unlinked_maintenance=true`.

## Forms And Validation

New or migrated complex forms should use React Hook Form and Zod.

Price, quantity and cost controls use `frontend/src/components/ui/NumberInput.jsx`
and the shared numeric input helpers. Localized user input becomes a canonical
decimal at the boundary; persisted values must never be reinterpreted under a
display locale. `backend/app/services/money.py` owns canonical decimal parsing,
the money predicate and the shared schema validator. Line amount derivation
remains in `lineAmount.js`, rather than individual forms.

- Procurement form schemas live in `frontend/src/utils/procurementSchemas.js`.
- Settings validation schemas live in `frontend/src/utils/settingsSchemas.js`.
- General validators live in `frontend/src/utils/validation.js`.

Settings still use the existing dirty-section navigation guard. Do not replace that globally unless the whole Settings flow is deliberately redesigned.

User-setting persistence contains operator choices, not duplicated frontend
catalog defaults. `useAppSettings.js` merges stored registry visibility with
`VISIBLE_IN_LIST_DEFAULTS` from `licenseColumns.js`; renewal-workbench columns
apply their own frontend catalog defaults. Keep new presentation defaults with
the catalog that renders them so adding a column does not require a backend
model change or database migration.

Notification and backup schedule inputs use the shared `0..23` hour contract.
Frontend parsing must preserve integer zero as midnight and leave blank or
invalid input for schema validation; do not use truthiness-based fallbacks for
these fields. Manager-digest eligibility includes `incomplete` as well as
`expired`, `expiring`, and `notice_due`, so an incomplete-only run still sends
the configured digest.

Notification eligibility and severity are centralized in
`backend/app/services/notification_classification.py`. Non-exempt records with
completeness below 100% are incomplete; upcoming records may be incomplete but
are excluded from expiry and notice alerts. Email delivery claims the singleton
database-backed run slot before sending and persists a compact admin-only
outcome summary.

The scheduler anchors each cycle's due times before webhook dispatch, evidence
recovery, and retirement work so crossing a configured hour does not skip that
cycle's notification or backup job. Webhook dispatch first collects due delivery
IDs, then loads and commits each delivery in a separate session; one delivery's
write transaction is not held open during later deliveries.

**Running more than one copy.** Jobs that must not run twice take a whole-job lock
through `app/services/job_lock.py` (`_run_database_job(..., lock="<name>")`), stored
in `scheduler_job_locks`: evidence-transfer retry, license retirement, maintenance
hand-over and the scheduled backup. A claim older than its stale time (30 minutes;
3 hours for the backup) is taken over. Webhook dispatch and daily notifications are
protected by their own per-record claims, and the audit-log prune is idempotent, so
they take no job lock. A new scheduled job must either take a lock or document why
it is safe to run twice.

Admin settings are grouped into four product areas:

- General: storage, notifications, SMTP, and OIDC.
- Data Management: canonical Companies and Departments / Cost Centres, license configuration, and import configuration.
- Integrations: API tokens, webhooks, and integration capability declarations.
- Operations: database backup and restore.

Reference-data services own NFKC-cleaned, case-folded identity resolution,
aliases, role promotion, rename/merge/delete invariants, and compatibility
mirror fields. Foreign-key IDs are authoritative; mirrors are updated in the
same caller-owned transaction and are never used to infer identity. CSV
execution re-resolves references before writing, and viewer department access
is scoped by canonical `cost_centre_id` while retaining the name-based payload.
`backend/app/services/reference_data_service.py` is the backend identity and
mutation boundary; `frontend/src/api/referenceData.js`,
`components/ui/ReferenceCombobox.jsx`, and
`components/settings/sections/ReferenceDataSection.jsx` own the frontend data
access, selection, and admin catalog surfaces respectively.

`services/schema_upgrade.py` owns schema upgrades. `upgrade_schema` is called
by startup (`main.py`, when `RUN_MIGRATIONS_ON_STARTUP` is on, the default) and
by the separate command `python -m app.upgrade`. With the setting off, startup
only calls `schema_is_current` and refuses to start on an out-of-date schema.

Before migrating, `upgrade_schema` calls
`backup_service.create_pre_migration_snapshot` to protect an existing SQLite
database whose schema needs upgrading. It keeps the newest three snapshots in
`pre-upgrade/` beside the database and reuses the first recent snapshot of the
same revision after a failed upgrade. Snapshot failure stops the upgrade before
migration. This database-only safety net does not replace a full deployment
backup for rollback.

The restore flow in `backend/app/routes/backup.py` must quiesce all database connections before swapping the file: `await db.close()` closes the request-scoped session, then `await engine.dispose()` drains the connection pool, then `backup_service.restore_backup()` deletes stale `-wal`/`-shm` files and replaces the `.db` file. When `RESTART_AFTER_RESTORE=true`, the route schedules `os.kill(SIGTERM)` after the response so a process manager can restart the API. The native systemd unit deliberately uses `Restart=always`: SIGTERM is a clean process exit, so `Restart=on-failure` leaves the service stopped after a successful restore. Native upgrades must republish and reload the current service template so lifecycle-policy fixes reach existing installs. Do not reorder or remove these steps - out-of-order execution leaves file handles open (Windows) or stale WAL pages that corrupt the restored database on restart.

`restore_maintenance.py` blocks new ordinary requests and scheduler database jobs
and waits for active requests and background jobs to drain before replacement.
Keep scheduler work inside its `_run_database_job` coordination boundary. The application starts the loop through `supervise_scheduler`, which starts `start_scheduler` again after a pause if it ever ends or raises; each job in the loop still handles its own errors so one failing job does not skip the others in that pass.

Restore accepts either an uploaded archive or an exact allow-listed filename
returned by the configured server backup directory. `backup_service` classifies
routine database backups separately from portfolio-recovery and
document-restore safety archives. Routine restores validate and replace only
SQLite. Document-aware restores first create a new database-and-document safety
archive, stage only the four managed storage directories, swap those
directories, and restore SQLite; a database failure rolls the storage swap
back. Never accept arbitrary server paths or use a generic zip extraction
operation here.

The clean-start portfolio reset is separate from database restore.
`backend/app/routes/operations.py` owns its admin-only preview and execution
endpoints, while `backend/app/services/portfolio_reset_service.py` owns the
fixed deletion scope and transaction. The service takes a SQLite immediate
write reservation, requires `backup_service.create_portfolio_reset_archive()`
to capture both the database and managed document directories, and only then
deletes portfolio, procurement, contract, document, delivery, and old audit
rows. Keep accounts and configuration outside this deletion list. The public
license reference sequence is reset to zero; internal database sequences are
not.

Upload size enforcement uses a two-layer defence. The HTTP middleware in
`main.py` (`reject_oversized_uploads`) bounds the complete multipart request
before FastAPI's body parser runs. Its ceiling is the applicable configured
payload limit plus `MULTIPART_ENVELOPE_ALLOWANCE_BYTES`; do not compare the
complete `Content-Length` directly with the file-payload limit. The measured
payload checks in `storage.validate_upload`, `validate_contract_upload`, the
invoice transfer validator, backup restore, and Official Extension package
intake are authoritative: a payload equal to its configured limit is valid and
only `len(content) > max_bytes` returns 413. The transport allowance remains
bounded so excessive multipart metadata cannot bypass the early defence.

Pending-order conversion uses a conditional UPDATE write-lock to prevent duplicate license creation from concurrent requests. Both `convert_pending_order_to_licenses` and `batch_convert_pending_order_to_licenses` execute `UPDATE pending_orders SET notes=notes WHERE id=? AND status != converted` immediately after the status guard. Because SQLite serialises writers, the second concurrent request sees `rowcount == 0` and raises 409 before any license rows are created. Do not remove this UPDATE or reorder it after any license creation - the lock must be acquired before the first license write. Read-only prerequisite lookups, including shared PO-total override inheritance, must finish before acquiring the lock so no extra database yield is introduced between lock acquisition and the first license flush. Conversion also snapshots `request_date` from the sourcing item and `purchase_date` from the pending order onto each resulting license. These are editable afterwards so imported and legacy records can be enriched through the normal write path.

Direct multi-license creation uses the additive `POST /api/licenses/batch`
contract. `create_license_batch_records` creates the ordered rows and resolves
`parent_line_index` links to an earlier row inside the caller's single database
transaction; route-level `license.created` audits commit with the same
transaction. Any validation, write, or audit failure rolls the whole batch
back. The Review License Data modal holds a synchronous submit lock until the
request settles. Optional filesystem attachments are deliberately post-commit.
Each staged file has a category and an explicit shared or license scope;
license-scoped files also identify their target row. An upload failure leaves
the batch intact and the UI directs the operator to retry from the created
license rather than resubmit. Batches containing more than one row
receive a `procurement_bundle_id`. New explicitly shared direct/manual uploads also
record the normalized PO number when available, allowing later direct-license uploads
to remain visible across licenses for that same PO without moving or backfilling older
documents. EULA and Entitlement are also procurement document
categories, but default to license ownership. The upload route accepts
`scope=auto|shared|license`; only procurement categories may use shared
ownership, and an explicit license scope overrides the historical category
default.

Financial PO identity uses `procurement_identity_key` in
`po_total_override_service.py`: pending-order ID, then procurement-bundle ID,
then normalized PO text, with currency in every group; unkeyed records remain
individual. `procurement_identity.py` collapses whitespace and case-folds PO
numbers, and `database.py` registers the same normalization for SQLite lookups.
Currency reassignment resolves the target group's override instead of carrying
the old currency's amount. Registry CSV exports use this financial identity and
include available shared documents when calculating completeness.

Invoice CSV cells preserve multiple identifiers as a JSON string array; a single
identifier remains plain text, including any commas inside it.
`import_/invoice_values.py` parses this representation without splitting a
single identifier on commas. Imported bundled support mirrors are synchronized
through `support_coverage_defaults.py` after field updates.

Single and bulk license deletion collect only license-owned `Document` paths
inside the transaction, commit database and audit changes first, then remove
those paths through the storage abstraction. Missing files are idempotent and
post-commit cleanup failures are logged without rolling back the already valid
database deletion. Pending-order procurement evidence remains in its owning
scope. A manual procurement-bundle document is removed only when deletion
leaves no license in that bundle. Active renewal/procurement work still blocks
deletion, but cancelled renewal sourcing history is retained after removing
references to the deleted predecessor. When a deleted parent shared a
maintenance record, the remaining eligible parent becomes the compatibility
primary; an orphaned maintenance record is retired instead of being left in an
invalid active state.

New admin sections should be added to the group that matches the operator's intent, not simply appended to the page. Integration-facing features should default to the Integrations group unless they are clearly general product configuration or operational recovery tooling.

## Modal And Dialog Pattern

Active modals should use `frontend/src/components/ui/ModalShell.jsx` for shell mechanics:

- overlay;
- dialog ARIA attributes;
- focus trapping;
- Escape routing;
- close button/header behavior;
- footer wrapper;
- overlay click policy.

Use `ConfirmDialog` for confirmation prompts and `DiscardChangesDialog` for dirty-form discard prompts. `useModalGuard` remains the shared dirty-close guard for forms that need discard confirmation.

## Custom Fields

Custom field behavior has two sources of truth:

- Backend definitions, keys, section, type, and value normalization live in `backend/app/services/custom_fields_service.py`.
- Frontend presentation helpers live in `frontend/src/utils/customFieldPresentation.js`;
  renewal and sourcing filters live in `customFieldRenewal.js` and
  `customFieldSourcing.js`.

Procurement-stage custom values are normalized rows in `sourcing_item_custom_values`; they are not embedded JSON and must be written through `custom_fields_service`. A definition's `renewal_behavior` is `clear`, `copy`, or `hide`: copy makes a one-time snapshot when renewal sourcing begins, clear presents an empty editable field, and hide excludes the field throughout renewal procurement and conversion. Later predecessor edits do not mutate copied snapshots. `show_on_sourcing_forms` independently controls ordinary sourcing-form visibility; hidden ordinary-sourcing values are preserved when visible values are replaced. Pending-order conversion transfers the reviewed sourcing snapshot atomically to the resulting license. Coterm merge retains a visible custom value only when the nonblank source values agree; conflicts remain blank for review. The response-only `carry_forward_on_renewal` property remains as a deprecated compatibility projection of `renewal_behavior=copy`.

Use `getCustomColumnId(def)` rather than manually building `cf_` keys. This prevents double-prefix values such as `cf_cf_contract_owner` and preserves compatibility with older field-key shapes.

CSV import should create custom field values through the custom-fields service helpers, not by constructing `CustomFieldValue` rows directly.
Native and mapped CSV preview/execute must validate typed custom fields through `custom_fields_service` before license rows are created. Currency custom fields use the same declared import number locale as native price fields. Invalid date, currency, boolean, or unknown custom-field values are removed from the row and recorded as skipped values before persistence, not late persistence failures. Full Data exports use immutable custom-field keys as headers so canonical Native round-trips do not depend on mutable display names.

## Backend Workflow Services

Route handlers should validate input, authorize the user, call service functions, and return responses. Workflow-heavy behavior belongs in backend services.

Large procurement route surfaces are split by workflow. The aggregator files `backend/app/routes/sourcing.py` and
`backend/app/routes/pending_orders.py` should only include sub-routers. Endpoint code belongs in the matching focused
module:

| Domain | Route Modules |
|--------|---------------|
| Sourcing | `sourcing_exports.py`, `sourcing_requests.py`, `sourcing_documents.py`, `sourcing_items.py`, `sourcing_conversion.py` |
| Pending orders | `pending_order_exports.py`, `pending_order_core.py`, `pending_order_documents.py`, `pending_order_items.py`, `pending_order_conversion.py` |

Do not add new procurement endpoints to the aggregator files.

Current important service boundaries:

- license calculations (mandatory-field applicability, completeness, expiry,
  line/effective quantities, recurring annual cost, and portfolio counters):
  `backend/app/services/license_service.py`;
- license response assembly (mandatory fields, completeness/expiry enrichment, creator account labels, scoped procurement document lookup): `backend/app/services/license_response_service.py`;
- license write workflow (single and atomic batch create, update/patch/delete invariants, maintenance relationship reconciliation, cancelled-renewal-history detachment during eligible deletes, post-commit managed-file cleanup inputs, editable procurement milestone parsing, maintenance-parent validation, manual procurement-bundle assignment, contract_id resolution from contract_number through `contract_identity_service.py`, predecessor_id wiring on renewal successors, create-time rejection of lifecycle chain fields via `REPAIR_ONLY_UPDATE_FIELDS`): `backend/app/services/license_write_service.py`;
- scheduled retirement normalization and due-date materialization, including
  maintenance retirement side effects and audit events:
  `backend/app/services/license_retirement_service.py`; the scheduler invokes
  it on its normal loop, and scheduled records are treated as retired by
  renewal, sourcing, maintenance-parent, and notification eligibility rules;
- shared PO-total override workflow (set/clear replication, create-time
  inheritance, and PO reassignment semantics across direct writes, imports,
  conversions, maintenance creation, and renewal successors):
  `backend/app/services/po_total_override_service.py`;
- contract-number identity checks (case-insensitive duplicate detection and unambiguous license `contract_id` resolution): `backend/app/services/contract_identity_service.py`;
- lifecycle rules (ordinary update guardrails, pending-renewal transitions, single-successor predecessor enforcement, renewed predecessor marking, admin repair target/cycle validation, and the canonical `REPAIR_ONLY_UPDATE_FIELDS` set that gates both the update and create paths): `backend/app/services/lifecycle_rules.py`;
- maintenance invariants (parent type eligibility, parent retirement checks, non-maintenance parent guard, active-maintenance type-change and retirement guards): `backend/app/services/maintenance_rules.py` — all call sites import from here; no inline maintenance checks outside this module;
- document storage abstraction, canonical path resolution, upload validation,
  scoped attachment directories, and shared upload/byte persistence
  (`StorageBackend` ABC with `LocalStorageBackend` as the active implementation):
  `backend/app/services/storage.py`; contract storage retains only its
  contract-specific MIME policy and unavailable-storage message in
  `contract_storage_service.py`;
- sourcing workflow (request/item list and mutation operations, reference and
  support normalization, coterm merge, conditional conversion reservation,
  pending-order/supplier creation, freeware conversion, status refresh, and
  delete side effects): `backend/app/services/sourcing_service.py`;
- sourcing CSV export assembly: `backend/app/services/sourcing_export_service.py`;
- pending-order CSV export assembly, including flat one-row-per-line-item output with repeated PO metadata and parent-only rows for orders with no items: `backend/app/services/pending_order_export_service.py`;
- CSV formula-injection neutralization for exported cells: `backend/app/services/csv_safety.py`;
- pending-order list/history queries, response assembly, create/update/delete,
  and single/bulk line-item management with shared editable-order guards:
  `backend/app/services/pending_order_service.py`;
- pending-order conversion orchestration (shared order loading, early
  conditional SQLite write-lock, complete one-to-one batch coverage
  validation, mode-specific payload preparation, shared prepared-item
  execution, mode-specific transaction finalization, evidence-transfer status
  and persisted invoice requirement, audit logging, response handoff):
  `backend/app/services/pending_order_conversion_service.py`;
- pending-order conversion helpers (new purchase license creation, maintenance parent resolution, status transitions): `backend/app/services/conversion/license_converter.py`, `backend/app/services/conversion/maintenance_linker.py`, and `backend/app/services/conversion/pending_order_status.py`;
- pending-order conversion document transfer (invoice validation/write and quote carry-forward into pending-order-scoped procurement documents): `backend/app/services/procurement_document_transfer_service.py`;
- pending-order conversion response enrichment: `backend/app/services/conversion_response_service.py`;
- license procurement trail response assembly:
  `backend/app/services/license_procurement_trail_service.py`;
- PO line allocation, preservation and non-reuse:
  `backend/app/services/po_line_service.py`; `po_line_register` stores issued
  numbers per normalized PO, and converted licenses share their source line's
  register entry;
- notice-date reminder reset:
  `backend/app/services/notice_reminder_rules.py`, shared by ordinary updates,
  field patches and CSV updates;
- native CSV decoding and row classification:
  `backend/app/services/csv_importer.py`; native and mapped parsers share raw
  row assembly while retaining separate field-presence rules and the typed
  persistence/display-value boundary in `ParsedRow`; preview preparation,
  warning gates, update-target annotation, and row execution belong in
  `backend/app/services/import_/import_workflow.py`; mapped decoding remains in
  `import_/mapped_parser.py`, batched LT-reference matching in
  `import_/license_matcher.py`, and reference candidate/override resolution in
  `import_/reference_resolution.py`;
- custom field definition operations, typed normalization, validation, and
  batched normal/import upsert paths:
  `backend/app/services/custom_fields_service.py`;
- renewal read model (async DB queries): `backend/app/services/renewal_service.py`;
- renewal workbench computation (pure, no DB, including annualized term value): `backend/app/services/renewal_workbench_model.py`;
- renewal command orchestration (start/cancel workflow, single and coterm successor creation, pre-creation predecessor guards): `backend/app/services/renewal_orchestrator.py`;
- user account workflow and invariants (list/create/update/delete, break-glass,
  active-admin guard, department assignment, password hashing, and security
  version changes): `backend/app/services/user_service.py`;
- maintenance link management, coverage snapshots, and mirror synchronization: `backend/app/services/maintenance_service.py` owns creation/linking/unlinking of `LicenseMaintenanceLink` rows, legacy-unlinked recovery, primary-parent reassignment, retirement cleanup, immutable `LicenseCoverageHistory` snapshots when active coverage changes, active-maintenance mirror updates on parents, and the compatibility behavior where `parent_license_id` remains the primary parent for older create/import flows while `maintenanceParentIds`/`linkedMaintenanceIds` expose multi-parent links in responses;
- canonical organization and cost-centre identity, aliases, roles, active state,
  usage, explicit canonical-or-alias lookup, shared pure alias-addition
  validation, shared rename/alias-transfer mechanics, merge/delete invariants,
  mirror synchronization, and CSV reference resolution:
  `backend/app/services/reference_data_service.py` and
  `backend/app/services/import_/reference_resolution.py`; organization and
  cost-centre persistence remain domain-specific and must not be replaced by a
  generic repository abstraction;
- authoritative Decimal report calculations, report-specific recurring eligibility,
  focused lifecycle-spend, procurement, recurring-forecast, portfolio,
  renewal, and perpetual-maintenance builders, native-currency summaries,
  grouped spend accumulation, and one final response-serialization boundary:
  `backend/app/services/reporting_service.py` — `GET /api/reports/detailed`;
- report-specific CSV serialization with formula-injection protection: `backend/app/services/report_export_service.py` — `GET /api/reports/detailed/export`;
- portfolio summary statistics (including the backwards-compatible numeric `annual_cost_by_currency` plus canonical `annual_cost_by_currency_decimal`): `backend/app/routes/reports.py` — `GET /api/reports/portfolio-stats`;
- audit logging and data-change webhook enqueueing: `backend/app/services/audit_service.py`;
- reusable structured audit detail contracts beyond generic field diffs: `backend/app/services/audit_contracts.py`;
- API token generation, hashing, scope encoding, and last-used mutation: `backend/app/services/api_token_service.py`;
- webhook event matching, signing, delivery, and retry dispatch: `backend/app/services/webhook_service.py`;
- notification-run claim/finalization, license-alert classification inputs,
  recipient grouping, delivery, and persisted summary accounting:
  `backend/app/services/notification_sender.py`; reusable eligibility and
  severity rules remain in `notification_classification.py`;
- document-processing result creation, supersession, selected-field
  validation/application, and review state changes:
  `backend/app/services/document_processing_service.py`; routes own document
  authorization, audit, and webhook publication only;
- Official Extension setting record loading/decoding/configuration checks:
  `backend/app/services/plugin_settings_service.py`; managed process and scoped
  runtime access remain in `plugin_runtime_service.py`, lifecycle transitions
  in `plugin_lifecycle_service.py`, and reviewable suggestion persistence and
  acceptance in `plugin_suggestion_service.py`.

License statistics and detailed reporting are sibling consumers of shared pure
money helpers, not consumers of each other. Their recurring-cost semantics are
intentionally different for incomplete rows: portfolio statistics retain the
currency bucket with a zero value, while detailed reports classify the row as
unpriced and omit it from spend. Do not extract a shared higher-level
calculation unless new characterization proves those contracts have converged.

Application SQL is written to run on more than one database. Constructs that differ between databases live in `app/services/db_portability.py`; `tests/test_unit/test_portable_sql_guard.py` fails when database-specific SQL is added elsewhere. PO-number matching compares `License.po_key` and `ProcurementDocument.shared_po_key`, which model validators keep equal to `normalize_po_number(...)` of the visible value. A row-lock query names the table it locks (`with_for_update(of=Model)`).

`DATABASE_URL` selects SQLite or PostgreSQL 16+. `services/schema_upgrade.py` owns schema creation and upgrades on both: on PostgreSQL an empty database is built from the models and stamped at the current revision, an existing one is upgraded with Alembic, and a database-wide advisory lock keeps concurrent copies from upgrading together. Migrations written before PostgreSQL support never run on PostgreSQL; every later migration must run on both databases. The SQLite migration history is kept in full, because restoring a backup replays migrations from the backup's revision; no baseline is planned. If one is ever introduced, it must name the oldest version that can still be upgraded or restored, and restore must say so clearly when it meets an older backup. Features that copy the SQLite file (in-app backup, restore, scheduled backup, portfolio reset) call `backup_service.require_file_backup_support` and answer `409` on PostgreSQL. The rule that a reference name cannot also be an alias is a database trigger on both databases, created by `app/models/reference_name_rules.py` whenever tables are built from the models (SQLite databases built by migrations got the same triggers from migration `9a0b1c2d3e4f`).

Timestamps read from the database are UTC without a time zone on both databases. SQLite returns them that way by nature; on PostgreSQL `configure_postgresql_connections` in `backend/app/database.py` converts every `timestamptz` value the same way and the session time zone is fixed to UTC (`engine_options`). API responses therefore carry the same timestamp text on both, and code comparing stored timestamps behaves the same. Create every engine through `engine_options` + `configure_connections`.

Tests run on both databases. `TEST_DATABASE_URL` selects PostgreSQL for the shared `db_session` and `separate_connections` fixtures in `backend/tests/conftest.py`; on a PostgreSQL run only tests using those fixtures, or marked `postgres`, are collected, and `sqlite_only` marks tests about SQLite itself. `POSTGRESQL_BASELINE_REVISION` in `schema_upgrade.py` marks the last migration that never runs on PostgreSQL; `tests/test_unit/test_postgres_schema.py` runs every later migration up and down on PostgreSQL and compares the result with the models.

SQLite connection settings are owned by `configure_sqlite_connections` in `backend/app/database.py`. Its `connect` listener enables `PRAGMA foreign_keys=ON` (every `ForeignKey` in the ORM models is enforced by the database, not just the ORM), sets a 15-second busy timeout and, for file databases, WAL mode. A request that waits out the busy timeout gets `503` + `Retry-After` (`database_operational_error_handler` in `app/main.py`). WAL keeps `-wal` and `-shm` companion files next to the database: every copy of a live database goes through the sqlite3 backup API (`_copy_sqlite_database`), which includes changes still in the `-wal` file; never copy the `.db` file on its own while the app runs. `_remove_sqlite_sidecars` owns deleting companion files. When the native installer or operator CLI opens the database as root, SQLite creates any companion files with the same owner as the database file, so the service can still open them. The SQLite database must be on a local disk; WAL does not work on network file systems. Do not remove this listener; the test engine in `conftest.py` applies the same function. The foreign-key pragma only affects new writes; existing rows with dangling references are not rechecked on deploy.

The 1.1.12 integrity migrations rebuild the affected SQLite tables to restore
`SET NULL` behavior for contract, pending-order, predecessor, parent, and
license-scoped procurement-document references. They deliberately stop when
dangling references already exist instead of silently discarding or rewriting
operator data. The following migration persists
`evidence_invoice_required` for recoverable evidence transfer, and the final
migration makes active parentless maintenance valid only when the explicit
`is_legacy_unlinked_maintenance` exception is set.

The 1.1.16 settings migration removes only three inert columns:
`UserSettings.notification_days`, `UserSettings.manager_email`, and
`GlobalSettings.auth_method`. Active notification timing and manager-email
configuration remain on `GlobalSettings`. Downgrade recreates the removed
columns with their historical defaults so the 1.1.15 ORM can start after a
code-and-schema rollback; the native upgrade workflow's recovery archive is
the authoritative way to preserve the exact pre-upgrade database.

The scheduled-retirement revision `e2f3a4b5c6d7`, corrected in 1.1.20, schedules
eligible retired records ending today or later, but leaves retired parentless
maintenance without the legacy-unlinked exception retired to preserve its check
constraint. Downgrade materializes scheduled retirement before removing the flag.
The 1.1.22 revision `c1a2b3d4e5f6` rebuilds `users` with SQLite AUTOINCREMENT so
deleted account IDs are not reused by later accounts authenticated through JWT
subjects.

`backend/app/routes/licenses.py` is now a thin route module. It should own auth, request parsing, query composition for reads, and audit-log wiring. It should not reintroduce field-level patch validation, maintenance-parent invariants, or response enrichment logic that now live in the license services.

Settings routes are split by responsibility while preserving existing API paths. `backend/app/routes/user_settings.py` owns `GET/PUT /api/settings`; `backend/app/routes/global_settings.py` owns global settings read/update endpoints; `backend/app/routes/integrations.py` owns admin integration actions such as test email and manual notification trigger; `backend/app/routes/backup.py` owns database backup/restore; and `backend/app/routes/operations.py` owns destructive operational maintenance such as the fixed-scope portfolio reset. `backend/app/routes/settings.py` remains only as a compatibility aggregator for older imports. Backup operations read their decision settings directly from the request session because those values must be authoritative; they must not use the TTL-cached settings service. A successful database restore invalidates the shared settings cache immediately after the replacement database is installed.

`backend/app/routes/csv_import.py`, `document_processing.py`, `users.py`,
`license_renewals.py`, and `license_maintenance.py` are endpoint boundaries,
not workflow owners. They resolve authentication and access, translate request
schemas, call the canonical services above, and coordinate audit/webhook
publication. Do not rebuild row execution, suggestion application, account
mutation, renewal, or maintenance workflows inside those route modules.

File I/O in `procurement_document_transfer_service` follows a post-conversion, phase-commit pattern coordinated by `pending_order_conversion_service`: invoice validation happens before conversion writes; the invoice is written inside the conversion transaction, so licenses and invoice commit together (a storage failure refuses the whole conversion with 503, and the file is removed if the commit itself fails); the pending evidence state commits with them. The quote transfer phase then writes files, commits its document rows, and compensates only that phase's files if its own commit fails, and it runs under a claim (`claim_evidence_transfer`: token plus time, stale after 15 minutes) so a conversion, a manual retry and the sweep never overlap. A later status-update failure must not delete already committed evidence because retries are idempotent. `evidence_invoice_required` is now only set on orders from older versions; completion/retry checks that a matching invoice row still has a stored file, and the sweep escalates such an order at once with an upload-the-invoice message instead of retrying. Evidence transfer records `pending`, `complete`, or `failed`; a failure is retryable/recoverable state and must not roll back the created licenses.

Procurement documents must be resolved by explicit scope with one canonical
precedence. `target_sourcing_item_id` isolates evidence to one sourcing or
pending-order line. `pending_order_id` is authoritative whenever present, even if
the row also carries `shared_po_number`; unrelated pending orders therefore never
share evidence merely because their PO text matches. Shared evidence stores the
PO number as typed, and matches licenses by the normalized PO number
(`normalize_po_number`: trimmed, inner whitespace collapsed, case ignored) in
listings, downloads, viewer scope, counts and completeness. Precedence is line
target → pending order → shared PO → license → manual batch. It is distinct
from financial PO grouping. `procurement_bundle_id` continues to identify
one creation batch and preserve older bundle-owned rows. `license_id` owns a Single
upload. The additive shared-PO field does not migrate, move, or backfill existing
documents.

New managed files use one stable-ID filesystem hierarchy under `attachments/`:
license evidence under `licenses/{license_id}`, procurement evidence under
`procurement/pending_orders/{pending_order_id}`, `procurement/bundles/{bundle_id}`,
or `procurement/licenses/{license_id}`, sourcing evidence under
`sourcing_requests/{sourcing_request_id}`, and contract evidence under
`contracts/{contract_id}`. Stored relative paths remain authoritative, so legacy
`documents/`, `procurement_documents/`, `sourcing_requests/`, and `contracts/`
paths continue to resolve. Human-editable PO numbers and folder labels must not
be used as physical storage keys.

Document, procurement-document, and contract-document uploads/deletes are
evidence amendments once they happen outside the original conversion
transaction. Their audit detail should use `mutationType=document_amendment`
and include operation, post-conversion flag, category, scope, related
license/order/PO or contract/folder identifiers, actor email, timestamp, and
optional deletion reason. Direct license custom-field upserts emit
`license.custom_fields_updated` with normalized before/after field diffs only
when at least one value changes; definition auditing remains separate.

Renewal command side effects belong in `backend/app/services/renewal_orchestrator.py`, with chain invariants delegated to `backend/app/services/lifecycle_rules.py`. Do not spread renewal lifecycle mutations across pages or routes. Successor creation must validate every predecessor before creating a new license row so stale single or coterm pending-order work cannot fork a renewal chain. Sourcing items are the editable license-field carrier through procurement: applicable standard fields and staged custom-field values must survive sourcing, pending-order editing, and conversion unless the user changes them. Renewal sourcing and coterm merge rows carry the predecessor's explicit maintenance coverage, or the type-appropriate default for older records, and conversion validates that coverage before creating the successor. Renewal conversion rereads the primary predecessor at the conversion boundary: an active parentless maintenance row is allowed to carry `is_legacy_unlinked_maintenance=true` only when that flag already exists on the persisted predecessor. Linked maintenance successors clear the flag, inherit the current primary parent, and create the normal association row and parent mirror; no parent link, mirror, or coverage snapshot is fabricated for an unlinked successor. Coterm maintenance successors are linked to the licenses of every predecessor, not only the primary; the successor stays unlinked (and keeps the legacy flag) only when no predecessor has a license.

Existing-successor linking is also owned by `renewal_orchestrator.py`. Initiation and
linking share the configured `renewal_action_days` boundary; when that setting is
unset they inherit `notification_days`, preserving the historical behavior without
coupling future renewal timing to expiration presentation. This boundary does not
change expiration statuses, alerts, filters, notification timing, or the workbench
viewing window. Linking requires an eligible predecessor and an Active or Upcoming
same-publisher successor that extends coverage and has no incoming renewal link.
Publisher is the only required matching identity field, normalized for case and
whitespace. Description, PO number, SKU, metric, and license type may differ;
both records must still be eligible renewable types, and a maintenance predecessor
requires a maintenance successor. The
operation uses the ordinary `renewed_to_id`, `renewed_from_id`, and
`predecessor_id` chain, preserves the successor's former LT reference in
`license_ref_aliases`, and stores link provenance on the predecessor so the
History procurement trail can explain the missing sourcing stages and the
link can be safely undone. The chain edge resolves renewal workflow immediately
but does not replace coverage state: a predecessor remains Active or Expiring
through its own end date, remains Expired during any gap before the successor
starts, and is presented as Renewed only after its term has ended and successor
coverage has begun. Renewal actions, alerts, and workbench rows are suppressed
as soon as the successor is secured. Current-cost reporting continues to include
the predecessor while its coverage remains current.

Existing-successor linking conditionally reserves both records before changing
the chain. For maintenance, it activates the successor for every predecessor
parent and persists `existing_successor_maintenance_state` with the previous
parent mirrors, added associations, and added coverage-history IDs. Unlinking
restores that snapshot only while each saved parent still exists and points to
the successor as active maintenance, and any previous active maintenance still
exists and is not retired. These checks concern active-record assignments;
they do not compare every mirrored field for later edits. A failed check returns
a conflict. Links created before snapshot support have no snapshot to restore.
The additive snapshot migration is
`d2b3c4d5e6f7`.

Ordinary writes and CSV updates that change term dates validate established renewal terms through
`lifecycle_rules.py`; pending-renewal state remains workflow-owned. Repeated
coterm sourcing merges preserve the complete predecessor set and move line-owned
quotes with their lines. Request-shared quotes are copied to independent storage
when unmerged siblings remain, with file compensation on a failed merge.

The UI and backend must use the same renewal-action boundary. Procurement initiation
still requires a budget owner; linking an already-purchased successor does not.
Pending work, retired records, perpetual records, ineligible license types, and
existing chain links remain protected. A linked Upcoming successor changes the
expiring predecessor's registry badge to `Renews in X days` (or `Renews today`) based
on the successor start date, while the underlying expiration status and any visible
coverage-gap warning remain unchanged. Pending procurement alone never produces that
countdown.

Renewal workflow state and coverage state are intentionally overlapping. A
license with `lifecycle_status=pending_renewal` continues to derive Expiring or
Expired from its end date; Pending Renewal describes the open sourcing or
pending-order workflow and must not replace that date-based state. Registry and
detail views keep the purple pending treatment while also showing the orange
Expiring or red Expired indicator. Pending filters and counts select the
workflow state, while Expiring and Expired filters and counts include pending
licenses whose dates place them in those buckets.

The renewal graph permits an intermediate license to have both incoming and
outgoing renewal links, but each predecessor may have at most one immediate
successor. Coterm successors may have multiple immediate predecessors:
`renewed_from_id` and `predecessor_id` identify the deterministic primary
predecessor, while `coterm_from_ids` contains the complete ordered predecessor
set, including that primary predecessor.

## Integration, Official Extension, And API Boundaries

LicenseTrack has two distinct extension paths:

- The public **Integration Framework** uses API tokens, webhooks, declared
  capabilities, document actions, document-processing results, and external
  sidecars. This is the supported path for custom and third-party automation.
- The internal **Official Extensions host** is reserved for optional packages
  published and signed by the LicenseTrack project. It is disabled by default
  and runs verified packages as trusted application code when an operator
  explicitly enables it.

The integration foundation currently includes:

- API tokens in `backend/app/routes/api_tokens.py`, authenticated through `backend/app/dependencies.py`, with hashes stored in `ApiToken` records and raw tokens shown once.
- Webhook endpoints and deliveries in `backend/app/routes/webhooks.py`, backed by `WebhookEndpoint` and `WebhookDelivery`, with signing secrets encrypted and delivery retries dispatched by the scheduler.
- Extension capability declarations in `backend/app/routes/extensions.py`, stored as `ExtensionCapability` records. Capabilities tell core that an external sidecar or connector is available; they do not load third-party code into core.
- Document actions in `backend/app/routes/document_actions.py`, exposed to the frontend only when the required capability and webhook subscriber exist.
- Document-processing endpoints in
  `backend/app/routes/document_processing.py`, backed by the workflow owner
  `backend/app/services/document_processing_service.py`. Integrations can
  submit proposed extraction output for review; the service supersedes older
  pending results, applies accepted license/custom-field suggestions through
  their canonical services, and records review state.

The Official Extensions host uses the existing internal `plugin_*` names to
avoid a broad implementation rename. Its foundation includes:

- Package intake, registry, manifest validation, lifecycle management, and
  managed runtimes in the existing plugin route/service modules.
- Ed25519 verification against pinned LicenseTrack release public keys. The
  verified signer identity comes from the configured trust store, never from
  self-declared manifest metadata.
- Persisted trust status, signer/key identity, signed digest, and verification
  time. Legacy unsigned installations migrate to disabled and unverified while
  their settings, versions, suggestions, and audit history remain intact.
- Encrypted settings, core-rendered `PluginSlot` buttons, action invocation, and
  generic suggestions for the existing supported target types.
- Explicit environment inheritance and permission checks for settings,
  documents, and draft contexts, plus process-tree cleanup on stop. These are
  correctness and operational safeguards, not a hostile-code sandbox.

Integration and Official Extension work should follow these boundaries:

- Treat documented API routes, import/export formats, and declared-capability integration points such as document actions as the supported integration surface.
- Keep company-specific connectors, sidecars, and automation outside core unless they become broadly useful product features.
- Do not add extension-specific code paths to core workflows without first defining a generic extension point.
- Core owns authorization, viewer department scoping, document access checks, audit logging, and user confirmation for data-changing extension workflows.
- Optional integrations and Official Extensions return explicit results or proposed changes; core applies mutations only after user review and through normal services and route-level invariants.
- Frontend-facing Official Extension work uses `PluginSlot` with core-defined context. Do not load extension-owned React or arbitrary DOM code.
- Backend integration and Official Extension work must not bypass service boundaries for procurement conversion, document storage, custom fields, user invariants, or audit logging.
- Document processing result acceptance is restricted to `ALLOWED_PATCH_FIELDS` from `license_write_service.py` plus existing custom fields. Lifecycle repair fields (`lifecycle_status`, `renewed_from_id`, `renewed_to_id`, `predecessor_id`, `coterm_from_ids`), procurement conversion state, and internal identity fields (`id`, `license_ref`) are explicitly excluded and will cause the accept call to fail without partial mutation.

Official Extensions are trusted server code running under the LicenseTrack OS
account. Access declarations and managed subprocesses do not prevent a malicious
package from reading application-accessible files or opening the SQLite database.
Install packages only from official LicenseTrack release channels. Arbitrary
third-party in-process packages are unsupported; use the public Integration
Framework instead. The internal contract and release checklist live under
`docs/plugin-authors/` for LicenseTrack maintainers.

API-token access is an alternative client authentication mechanism, not a replacement for human/browser authentication. Add new token access by explicitly mapping routes to scopes in `dependencies.py`; do not make API tokens implicitly valid for every authenticated route. Use narrow scopes first and add audit context for data-changing API-token requests.

Webhook events should represent durable product events, not UI gestures. Emit them through audit-backed data changes or explicit extension action requests so event payloads stay stable and observable. Webhook signing and retry behavior belongs in `webhook_service.py`; route handlers should only create/update endpoints, enqueue test deliveries, or request retries.

Stable public API expectations live in `docs/extension-authors/api-stability.md`,
and public integration positioning lives in `docs/extension-authors/overview.md`.
Internal Official Extension implementation and signing guidance lives in
`docs/plugin-authors/` and is not a frozen public package compatibility promise.

## Quality Gates

Use these checks during normal development:

```powershell
python scripts/check_docs.py
python -m mkdocs build --strict
```

```powershell
cd frontend
npm run lint
npm run test:run
npm run test:coverage
npm run test:e2e
```

```powershell
cd backend
py -3.12 -m ruff check .
py -3.12 -m pytest tests
```

The frontend suite uses Vitest/jsdom for API clients, workflows, UI components, hooks, router permissions, query invalidation, endpoint contract checks, and report interactions. Test files run in jsdom by default; files that test plain logic and use no browser API are listed in `frontend/vitest.node-tests.js` and run in the faster Node environment. Coverage thresholds are configured in `frontend/vitest.config.js` and checked by `npm run test:coverage`, which is what CI runs; `npm run lint` fails on warnings. Browser smoke coverage lives under `frontend/tests/e2e` and runs through Playwright.

The core write paths (add, edit, procurement conversion, maintenance renewal, CSV round trip) are also tested end to end against a real backend: `npm run test:e2e:real` (config `frontend/playwright.real.config.js`, specs in `frontend/tests/real-backend/`) starts uvicorn with a throwaway database and `STRICT_REQUEST_FIELDS=true`, plus the Vite dev server, and checks the stored records through the API. It needs Python 3.12 with the backend requirements installed. Credentials are generated per run by `frontend/tests/real-backend/credentials.js`. CI runs it as the `real-backend-e2e` job.

The backend suite currently covers the route map, health endpoint, startup/lifespan behavior, scheduler helpers, conversion helpers, response builders, CSV analysis/export safety, procurement document download/delete/amendment-audit paths, sourcing request conversion and converted-state locks, pending-order export edge cases, user role invariants, API-token auth, webhooks, extension capabilities, document actions, and document processing result intake/review/custom-field acceptance. Keep new service-level behavior covered close to its owning service and add integration coverage when route dependencies, status codes, scoped document visibility, token scopes, or extension availability are part of the contract.

Run `npm run build` before release packaging.

## Human Session Authentication

`services/human_session_service.py` owns individually revocable login identities
in `models/human_session.py`. Each local or OIDC login creates a new identity.
The signed HttpOnly browser-session cookie stays unchanged while refresh updates
the identity's server-side expiry. Refresh and logout responses never replace or
clear this cookie, so delayed responses cannot overwrite a subsequent login.
Logout revokes the current identity, including its refreshed bearer tokens; it
does not change the user's account-wide security version. Password and user
security changes retain account-wide invalidation. A password change advances
the initiating identity's version atomically with the user update.

The cookie has no persistent browser expiry; the session row enforces the
configured sliding lifetime and reduced timeout settings. Closing the browser
may discard it. Human tokens without a recorded session identity require a fresh login after
upgrade and cannot authenticate or refresh. Revocation tombstones survive through token expiry, and login prunes
expired session rows. The additive Alembic revision is `e3c4d5e6f7a8`; downgrading
removes session identities and requires users to sign in again.

The frontend uses cookies for same-origin requests and in-memory bearer tokens
for split API deployments. Refresh scheduling reads the session deadline that
`rememberSessionExpiry` stored on the browser's own clock (see the state machine
below). BroadcastChannel shares refreshed credentials only
between tabs already holding the same identity, without persisting tokens.
Activity and logout locking are shared within the frontend origin. Browser-session
cookies still use SameSite=Lax; cross-site split deployments rely on bearer login
and must sign in again after a reload if the browser cannot send the API cookie.

`useAuth.js` cancels queries and clears the TanStack Query cache and dismissed
attention state on manual, inactivity, or cross-tab logout. The API client shares
one in-flight refresh per tab, waits for it before protected requests, and uses a
session-generation counter to ignore stale authentication responses. Activity,
lock, and expiry metadata are shared through localStorage; bearer credentials
are shared through BroadcastChannel and retained only in memory.

Session-cookie requests that change data (POST, PUT, PATCH, DELETE), including
sign-out, must carry the
`X-LicenseTrack-Request: 1` header. The frontend API client always sends it; bearer and
API-token requests don't need it. The header forces a CORS preflight, so other sites
can't make a signed-in browser send writes.

`dependencies.require_session_request_header` owns this check for authenticated
routes and cookie sign-out. `services/auth_attempt_tracking.py` owns the shared
10,000-key cap and expired-entry pruning for local and OIDC sign-in counters.
The routes retain their attempt limits and windows. OIDC reserves an attempt
before awaiting its callback and releases successful attempts, removing empty
entries; failed and in-flight attempts share the same limit.

### Session state machine

- **Server.** A login creates a `HumanSession` (`issued_at`, `expires_at`). The
  effective expiry is `min(expires_at, issued_at + session_timeout)`. Only
  `POST /api/auth/refresh` slides it; ordinary requests don't. Logout writes a
  revocation tombstone, and a password change bumps the security version. The
  session, login, refresh and change-password responses return `expires_in`
  (seconds remaining, from `routes/auth.py::_expires_in`).
- **Client.** `rememberSessionExpiry` (`api/client.js`) stores `now + expires_in`
  on the browser clock under a namespaced localStorage key shared by all tabs of
  that session; it is the only writer. User input stamps a shared activity key,
  and a 1-second timer logs out after `session_timeout` of inactivity. While
  activity is recent, the client refreshes once
  `now >= expiry - min(60 s, timeout / 2)`. In-flight refreshes are shared across
  callers.
- **Tabs.** Expiry and activity are shared through localStorage. Logout and login
  propagate through storage events. Bearer tokens (split deployments) are shared
  through a BroadcastChannel, same session only. A generation counter drops
  responses that arrive after a logout or login.
- **Tests.** `sessionClock.test.js`, `sessionCoordination.test.js`, and the
  multi-tab test `frontend/tests/e2e/session-multitab.spec.js`.
