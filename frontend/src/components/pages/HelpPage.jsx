import React, { useMemo, useState } from "react";
import Icon from "../ui/Icon.jsx";

const HELP_ARTICLES = [
  {
    id: "procurement-flow",
    category: "Workflows",
    title: "Procurement flow",
    summary: "Move requests through the purchasing route that matches the entitlement and maintenance being acquired.",
    sections: [
      {
        heading: "Flow",
        body: [
          "Sourcing requests can hold one or more license lines, documents, supplier details, notes, and renewal context.",
          "License Type is optional on sourcing lines. A zero-cost Freeware / Open Source line converts directly to an active Registry license, preserving its sourcing relationship and Request Date without creating a pending order, Purchase Date, PO, invoice, or purchase price.",
          "Perpetual, OEM, Freeware / Open Source, subscription, and SaaS lines can classify maintenance as included. For subscription and SaaS lines, included maintenance uses the same dates and total value as the subscription. Separately tracked maintenance creates or links a maintenance line with its own procurement lifecycle and is only available for perpetual, OEM, or Freeware / Open Source parents.",
          "Service and Other lines have a Renewable? option, off by default. A renewable line renews like a subscription; a one-off line is retired automatically after its end date. Other lines also need a short Type Description, such as Training voucher.",
          "When a purchase is ready for procurement tracking, convert the sourcing request to a pending order. A pending order can start with a real PO number, a procurement reference, or only its Pending Order ID while the formal PO is still being created.",
          "A pending order cannot become active licenses until a real PO number is recorded. Pending orders keep the PO-level context and editable line items until the order is fulfilled.",
          "When a quote gives only a total, enter it as PO total (manual) in Edit Pending Order. This needs every line in one currency. Line prices are not changed, and the total is never spread across lines. Pending Orders marks the value Override, and every license converted from the order shows it as its Total PO Value.",
          "When the licenses are ready to enter the portfolio, convert the pending order. Each line becomes a license record, procurement evidence is retained, the actual delivered entitlement and maintenance dates are confirmed, and converted orders are locked.",
          "Sourcing Overview requests start collapsed; expand a request to review its lines. History buttons on Sourcing Overview and Pending Orders open second, read-only tables below the active work. Converted and cancelled records stay searchable there without cluttering the live pipeline.",
          "Edit Sourcing Request updates the supplier, contact, notes, and all open line items in one atomic save; converted and cancelled lines remain read-only. Documents of any category can be added and reviewed in the Documents section.",
          "When you change the supplier in Edit Sourcing Request or Edit Pending Order and a supplier contact is set, LicenseTrack asks whether to update the contact. Leaving it empty is a valid answer.",
          "New Purchase Order documents, conversion invoices, and documents attached during Add License use the same split or expanded preview while their forms remain editable.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "Use Documents in the sourcing or pending-order action menu to open the shared document workspace. Upload, preview, download, and delete documents there when permitted.",
          "PO documents and invoices are shared by licenses created from the same pending order.",
          "A reused PO number does not share documents across unrelated pending orders.",
          "Procurement Reference is optional workflow metadata for an internal request or approval number. It can help track an order before the formal PO number exists.",
          "Sourcing history can link forward to the related pending order, including converted pending orders that now live in PO history.",
          "Pending order history can link forward to created licenses. For multi-line orders, expand the order and use View License on the line.",
          "History tables are paginated. Record fields are read-only there, while the Documents action keeps workflow evidence available.",
          "Maintenance lines require an explicit perpetual, OEM, or freeware/open-source parent during conversion. A maintenance line can later be linked to additional eligible parents from License Details.",
          "Mixed requests are item-aware: paid lines follow the pending-order path, while Freeware / Open Source lines retain their direct Registry conversion.",
          "Freeware with positive included-maintenance cost follows the pending-order path because the maintenance purchase still needs ordinary procurement evidence.",
          "Included maintenance contributes to sourcing and pending-order totals once. Separately tracked maintenance contributes through its own maintenance line.",
          "Est. Line Total is the estimate for one line. If it differs from quantity x unit price, the form shows a hint with the calculated value; the hint does not block saving.",
          "Copy shared fields copies only non-empty values from the first line, including secondary contacts, and reports how many fields it copied to how many lines. It never blanks a value on another line.",
          "Budget owner: a line's own budget owner is always used. A renewal line with one predecessor falls back to that license's owner when the line has none. A merged coterm line whose predecessors had different owners stays blank, and conversion requires you to choose one.",
          "During conversion, the End Date field is hidden for perpetual, OEM, and Freeware / Open Source lines, because those types never carry an end date.",
          "A batch conversion must cover every eligible order line exactly once. LicenseTrack rejects missing, duplicate, already converted, or ineligible line IDs before creating any licenses.",
          "An invoice uploaded with a conversion is stored together with the new licenses; if it cannot be stored, nothing is converted and you can retry with the same file. If the post-conversion quote transfer fails, the licenses stay committed and the order remains retryable.",
          "Maintenance cost describes the selected coverage period. Reports annualize recurring multi-year records and allocate selected report ranges by overlapping days.",
        ],
      },
    ],
  },
  {
    id: "renewal-workflow",
    category: "Workflows",
    title: "Renewal workflow",
    summary: "Start renewals, track predecessor and successor records, and handle coterm opportunities.",
    sections: [
      {
        heading: "Flow",
        body: [
          "The renewal workbench surfaces licenses approaching expiry and flags records that need attention, such as missing documents or high value. Admins can configure when renewal actions become available independently from the expiry alert window; until configured, the action window inherits the alert value.",
          "An unhandled notice deadline inside the window also brings a license into the workbench, even when its end date is further out. Rows are ordered by whichever deadline comes first. When the notice date is earlier, the Due Date column shows it with an N marker, and the row is flagged Notice deadline in N days. The Notice Due view lists these rows.",
          "Click the Due Date, Publisher / Software, Supplier, Budget Owner or Value header to sort by that column: once for ascending, again for descending, a third time to return to the standard order. With the keyboard, Tab to the header and press Enter or Space. Value sorts inside each currency and keeps currencies apart, because amounts in different currencies are not converted. Export CSV downloads the rows and columns currently shown, in the order shown, with dates as YYYY-MM-DD, plain decimal amounts and the currency code in its own column.",
          "Included maintenance on a perpetual, OEM, or Freeware / Open Source license gets its own workbench row, marked (included maintenance), when the maintenance end date is inside the window. Start maintenance renewal creates a sourcing request with one maintenance line that already names the supported license, starting the day after the included maintenance ends. Record existing maintenance opens the ordinary maintenance form for maintenance that was already bought. Coverage stays Included until the new maintenance record exists; activating it keeps the included period in Coverage History.",
          "Starting a renewal marks the current license as pending renewal and creates sourcing-stage work. Pending describes the procurement workflow: the license remains Expiring and can become Expired according to its end date, so it appears in both applicable filters. The successor license is not created until the related pending order is converted.",
          "When conversion completes, LicenseTrack creates and links the successor while preserving the renewal chain. The predecessor keeps its date-based Active or Expiring state until its own term ends.",
          "If the next term was already purchased as another active or upcoming license from the same publisher, use Link Existing Successor once the predecessor is inside its renewal-action window. LicenseTrack adopts that record as the normal renewal successor without creating duplicate sourcing or pending-order work.",
          "Renewal sourcing and conversion preserve the predecessor's maintenance classification. Older recurring records without a stored value receive the type-appropriate default instead of losing coverage during renewal.",
          "Admins can configure each custom field to start blank or copy its current value into renewal sourcing. A copied value is a snapshot taken when renewal starts and remains editable throughout sourcing, pending order, and final conversion.",
          "A maintenance record imported as legacy unlinked can renew without a parent. If it is still unlinked at conversion, the successor keeps the legacy-unlinked marker; linking the predecessor before conversion or the successor afterward creates the normal parent link and mirror.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "Renewal successors inherit the predecessor license reference.",
          "For separate terms purchased on one PO, edit a sourcing line and use the Term succession section near the bottom to add a next term or select existing request lines as its predecessors. Multiple earlier lines can feed one combined future term. The links stay with the lines through Pending Orders and become license renewal links when the whole PO is converted.",
          "A linked future term is Upcoming until its start date. Its predecessor no longer needs a separate renewal action. At conversion, invoices for these multi-term purchases default to Single so each year's invoice can be attached to its own term; the scope remains editable.",
          "Maintenance terms can be planned the same way, in chains of any length (year 1, year 2, year 3, and so on). Maintenance terms follow maintenance terms only. A later term without its own parent supports the same license as the term before it. Each term becomes the parent's active maintenance on its own start date: a daily check hands over coverage, and the previous period stays in Coverage History.",
          "Service and Other records take part in renewals only when marked Renewable. One-off Service and Other records never appear in the workbench, never raise expiry alerts, and are retired automatically after their end date.",
          "High-value flags compare each row with the threshold set for its own currency. No currency conversion is applied, and a currency without a threshold is never flagged.",
          "The renewal area in License Details can be hidden with its close button. It returns when you reopen the license or open another one. The Term chain for a renewal chain sits in the History section and starts collapsed.",
          "When an existing license is linked as the successor, its former LT reference remains reserved, searchable, and visible in the procurement trail.",
          "Linking an existing maintenance successor updates every parent covered by the predecessor. Unlinking restores the previous coverage and relationships; if coverage has changed since linking, review those relationships before unlinking.",
          "A secured successor removes further renewal actions and workbench alerts. The predecessor becomes Renewed only after its own term has ended and successor coverage has started; a date gap remains Expired until then.",
          "An expiring predecessor with an actual linked Upcoming successor shows Renews in X days, or Renews today, based on the successor start date. A coverage gap stays visible, and pending renewal procurement alone does not show this countdown.",
          "Cancel renewal work before it reaches a pending order when the purchasing motion changes.",
          "Coterm renewals merge multiple renewal lines so several predecessor licenses can align to one successor period. Remove or change Single line-specific quote or procurement documents to Shared before merging; coterm merge does not retarget them.",
          "Estimated annual value in the Renewal Workbench annualizes a multi-year term rather than showing the complete term cost as one year. A one-year term counts up to 366 days, covering leap years and terms that end on the anniversary date, so it is never scaled down.",
        ],
      },
    ],
  },
  {
    id: "license-registry",
    category: "Feature reference",
    title: "License registry",
    summary: "Search, filter, edit, and review the full software license portfolio.",
    sections: [
      {
        heading: "How it works",
        body: [
          "The License Overview table is the central portfolio registry. It supports search, status filters, a toolbar column-category selector for Standard, Advanced, Computed, and Custom Field list columns, saved views, Current View and Full Data CSV exports, and inline edits for common fields.",
          "Hover or focus the Expiring or Expired stage above the table to see what is behind the number, for example \"12 expiring · 5 renewal in progress · 1 retiring · 6 not started\". A license with a renewal in progress that is also scheduled for retirement counts as renewal in progress, so the parts always add up to the stage count.",
          "Sortable headers use the value shown by the column: dates and timestamps follow chronology, PO Total uses the whole PO value, Expiration follows lifecycle urgency, and typed custom fields use their number, date, boolean, or text meaning. Headers without a supported value remain draggable but do not offer sorting.",
          "Group columns: click the grouping button in the toolbar, then drag a column header onto the strip (or use Add grouping) (groupable headers are underlined while the strip is open) to group by PO #, Publisher, Supplier, Cost Centre, Type, Start year, End year, Status, Currency, Contract # or Budget Owner. Add a second column to nest groups. Groups start collapsed; each header shows its line count, the line total per currency and the earliest end date, and PO groups also show the Total PO Value with a warning when a manual PO total differs from the lines. While grouped, the table scrolls instead of paging and the select-all box selects every line that matches the filters. Saved views keep the grouping; CSV export stays a flat list in grouped order.",
          "Opening a license shows the detail panel with fields, custom fields, documents, notes, maintenance actions, renewal actions, contract links, and a History section with creator timestamps plus linked procurement trail records when available.",
          "Add License opens Review License Data. You can add several license lines, configure included maintenance on supported lines, configure separately tracked maintenance on eligible parent lines, and save the complete batch in one operation. If any line fails validation, none of the licenses are created. Choosing a license type applies its default Maintenance Coverage, so a new subscription or SaaS line starts as Included.",
          "The ⓘ next to License Type explains the two types people mix up: Maintenance is updates and vendor support for a license you own; Service is consulting, training, implementation and standalone support contracts (for example premium or third-party support).",
          "The browser address reflects the page and the selected license, for example /licenses/123. Back and Forward move between pages, a copied address opens the same page or license for a signed-in user who can see it, and after signing in you return to the address you asked for. Opening a License Details section adds its name to the address, for example /licenses/123#documents, so a shared link opens that section too. The names are key-dates, details, maintenance, relationships, documents, completeness, notes, custom-fields, and history.",
        ],
      },
      {
        heading: "Standard fields",
        bullets: [
          "LT Ref: LicenseTrack's automatically assigned entitlement-chain reference. Renewal successors keep the same reference so related records remain traceable.",
          "External Ref: an optional identifier from another system, import source, or internal administration process.",
          "Publisher and Description: identify the software product and the organization that publishes it.",
          "Contract #, PO #, Procurement Reference, and Invoice #: commercial and workflow references used to reconcile the license with contracts, purchase orders, internal requests, and invoices. A license can hold multiple invoice numbers; the first invoice is treated as the primary value shown in the table and CSV exports.",
          "PO line number: every record with a PO number gets a PO line number that LicenseTrack generates, so PO # plus line identifies one purchase line. It is unique per PO (PO numbers are compared ignoring case and extra spaces), is never reused after a line is removed, and is read-only everywhere. License Details show it in the PO # label, for example PO # · LINE 3; the Registry offers an optional PO Line column (hidden by default). Included maintenance shares its license's line; separately tracked maintenance is its own line. Changing a license's PO number keeps its line number when that number is free on the new PO, otherwise it takes the next free one; changing a pending order's PO number moves all of its lines together. Clearing the PO number removes the line, and a renewal starts without one until its own PO number is set.",
          "Supplier: the reseller or vendor that supplied the license. Leave empty for a direct publisher purchase.",
          "Cost Centre and Budget Owner: identify the internal owner. The budget-owner email receives renewal notifications when configured and when the license's renewal notifications flag is enabled.",
          "Secondary Contacts: additional internal contacts copied on budget-owner renewal emails. They are useful for application owners, technical owners, or shared mailbox stakeholders who should stay informed without replacing the budget owner.",
          "Supplier Contact: whoever you bought from - the reseller, or the publisher for direct purchases. Email Supplier and the contact link pre-fill a message to this address.",
          "Type: the license model, such as subscription, perpetual, maintenance, SaaS, OEM, freeware, service, or other. Service is useful for installation, implementation, or managed services; Other keeps uncommon purchases visible and needs a short Type Description. Service and Other are one-off purchases unless Renewable? is ticked: a renewable one renews and counts toward recurring cost like a subscription, and a one-off one is retired automatically after its end date.",
          "Certificates, domains and other renewables: choose the Other license type, give it a Type Description such as \"SSL/TLS certificate\" or \"Domain name\", tick Renewable?, and set the start and end dates to the validity period. It then appears in the Renewal Workbench, raises expiry alerts and counts toward recurring cost like a subscription.",
          "Leave Renewable? unticked for one-off items such as a training voucher: they retire automatically after their end date.",
          "Metric, Purchase Quantity, Quantity per Unit, and Effective Quantity: the metric describes how entitlement usage is counted. Purchase Quantity is the count bought on the order, Quantity per Unit describes the entitlement size of each bought unit, and Effective Quantity is calculated from those two values.",
          "Metrics: Per User, Per Device, Per CPU, Per Core, Site License, Concurrent Users, Enterprise-wide, User CAL, Device CAL, Per Server, Per Installation (node-locked), Points / Credits, and Other / Unknown. For Other / Unknown, an optional Metric Description says how the license is counted.",
          "SKU: the publisher or supplier product code used to identify the purchased item.",
          "Unit Price, Total PO Value, and Currency: retain acquisition values. Unit prices are shown with every stored decimal (at least two, for example 0.1234) while totals show two decimals. Unit Price is line-level acquisition pricing, and Line Total is always quantity x unit price (enter a precise or net unit price when an invoice line needs it); Total PO Value is computed from license rows sharing a PO number unless an editor or admin sets one shared manual override from License Details. Freeware/open-source acquisition pricing is zero, while paid maintenance remains separately visible under Maintenance.",
          "Start Date and End Date: the active entitlement period. Perpetual, OEM, and Freeware / Open Source licenses never carry an end date; Service and Other may have one.",
          "Notice Date: an optional manually entered contractual notice deadline, such as the last date to cancel or change renewal terms. It is not calculated from the end date, and can be marked handled after review.",
          "Request Date: when the originating sourcing item was created. It marks the beginning of the procurement request.",
          "Purchase Date: the actual purchase milestone confirmed by the license manager during pending-order conversion. It is not inferred from the date the pending order was created.",
          "Portal URL: the service or administration URL for a SaaS license.",
          "Notes: free-form operational context. Notes are shortened visually in the table but exported in full.",
        ],
      },
      {
        heading: "Record identifiers",
        bullets: [
          "License Record ID: the immutable database ID for one exact license row. It is distinct from LT Ref, which identifies the entitlement chain and is retained by renewal successors.",
          "Sourcing Request ID: the database ID for the parent sourcing request that groups one or more sourcing lines.",
          "Sourcing Line ID: the database ID for one requested license line within a sourcing request.",
          "Pending Order ID: the database ID for the pending-order record, independent of its commercial PO Number and optional Procurement Reference.",
          "Pending Order Line ID: the persistent database ID for one license line attached to a pending order. When a sourcing line moves into a pending order, the same line record is carried forward, so its Sourcing Line ID and Pending Order Line ID intentionally have the same numeric value. It is distinct from the generated PO line number, which identifies the line on its PO.",
        ],
      },
      {
        heading: "Advanced and computed fields",
        bullets: [
          "Created By: the account that created the license record. It can fall back to email, user ID, or a legacy label when the original account is unavailable.",
          "Created: when the license record itself was created in LicenseTrack. The overview column shows only the date; License Details history keeps the full timestamp. This differs from Request Date and Purchase Date: those fields preserve the earlier procurement history.",
          "Last Updated: when the license record was most recently changed.",
          "Lifecycle Status: LicenseTrack workflow metadata, such as pending_renewal, renewed, or legacy. It supplements the calculated expiration state.",
          "Sync Status: integration metadata describing synchronization with an external system. It is normally empty when no external integration manages the record.",
          "Last Synced: the most recent recorded synchronization timestamp for an external integration.",
          "Maintenance Coverage: classifies maintenance as unknown, not applicable, included, or separately tracked. Included maintenance stays on the parent; separately tracked maintenance uses a linked maintenance license and is limited to perpetual, OEM, or Freeware / Open Source parents.",
          "Maintenance Start and End: identify the maintenance coverage period. For separately tracked maintenance, the parent mirrors the active maintenance license's dates. For subscription and SaaS records with included maintenance, maintenance dates are derived from the subscription dates.",
          "Maintenance Pricing Basis, Covered Quantity, Maintenance Unit Price, and Maintenance Cost: describe included maintenance as one flat coverage fee, a per-unit calculation, or Free (no charge). Free stores a zero maintenance cost and hides the cost fields; the record counts as priced but adds nothing to maintenance spend. For subscription and SaaS records with included maintenance, Maintenance Cost is derived from the subscription acquisition total and the derived fields are hidden in create and conversion forms.",
          "Maintenance status: for perpetual, OEM, and Freeware / Open Source records with included maintenance and a maintenance end date, maintenance is active, expiring (inside the expiry alert window), or expired. Expiring and expired maintenance show a badge in the registry and in the Maintenance section, and the Maintenance due filter lists them.",
          "Docs: the number of visible license-owned and procurement documents associated with the record.",
          "Line Total: quantity multiplied by unit price for the individual license row.",
          "PO Total Override: an optional manual whole-PO value used when an invoice has one total but no usable line breakdown. It is shared by every license from the same pending order (or, for licenses not created from one, the same PO number) in the same currency, and can be set or cleared from any of those records. A manual PO total entered on a pending order becomes this override on every license converted from it.",
          "Expiration: a calculated label derived from lifecycle state, start date, and end date, such as Upcoming, Active, Expiring, Expired, Perpetual, Renewed, or Legacy.",
          "Complete: the calculated percentage of admin-required fields and evidence currently present on the record.",
          "Custom Fields: organization-specific fields created by an admin. Their meaning depends on the field definition configured for this installation.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "Perpetual, OEM, Freeware / Open Source, and one-off Service or Other records are not incomplete for missing an end date. A renewable Service or Other record needs one.",
          "An OEM or Freeware / Open Source record saved with an end date before 1.1.24 keeps it until the record is edited; saving it in the full Edit form then clears the end date.",
          "Fixed-term and recurring records cannot be saved with an end date before their start date. A recurring record without an end date remains active but incomplete instead of being treated as perpetual.",
          "For a direct freeware or open-source record, use the ordinary Add License form and choose Freeware / Open Source as the License Type. EULA, proof-of-entitlement, and publisher-contact completeness checks do not apply. Contract, PO, invoice, and quote checks also do not apply unless paid included maintenance is present. Cost centre and budget owner requirements still apply.",
          "Annual cost totals are active recurring-cost rollups: active, perpetual-status, and expiring subscription, SaaS, maintenance, renewable Service and Other, and current paid included-maintenance costs are included; multi-year records are annualized, and selected report ranges allocate recurring cost by overlapping days. Zero-cost freeware, one-off Service and Other, and upcoming, expired, retired, renewed, and legacy records are excluded.",
          "Annual cost is calculated from license lines, so a manual PO total is not reflected in it. When that matters, the License Overview header and Reports note how many POs have a manual total not reflected there.",
          "Request Date preserves sourcing-item creation history, including direct freeware conversion. Purchase Date is added only when a pending order exists. Both can also be edited to enrich imported or legacy records.",
          "If Notice Date falls after End Date, LicenseTrack warns but still allows the value to be saved.",
          "Marking a notice date handled suppresses future notice deadline reminders for that date. Changing the notice date clears the handled state.",
          "Click the Invoice # value or add control in Key Dates & Contract to manage multiple invoice numbers. Reorder the list to choose which invoice appears as the primary invoice in the Registry and exports. The full Edit form lists every invoice number too, so saving it keeps them all.",
          "The full Edit form offers the Maintenance type only on records that are already maintenance. Add new maintenance from the Maintenance section of the license it supports.",
          "For perpetual, OEM, and Freeware / Open Source records with Included coverage, Edit maintenance in the Maintenance section changes the included maintenance period, pricing basis, and cost. The cost is optional. Records whose maintenance is tracked on a linked maintenance record are edited through that record instead.",
          "The identity header shows the external reference next to the LT reference when an external reference exists.",
          "The History section shows the License Record ID, creator account name, record creation timestamp, last-update timestamp, and the Procurement Trail linking back to sourcing and pending-order history when those source records exist.",
          "Prices on every line in Review License Data use your configured number format.",
          "Prices, quantities and totals are typed in your number format, with or without thousands separators (2443.00 or 2,443.00 under 1,234.50). Text in another format is refused with a message next to the field instead of being changed. Under 1.234,50 and 1 234,50, a single dot followed by exactly three digits (1.234) is ambiguous: type 1234 or 1,234.",
          "Inline editing is for quick field corrections; use the detail panel for full review. Supplier Contact, Budget Owner, Currency, Purchase Date, and Maintenance Coverage can be edited inline. Portal URL is editable inline on SaaS records, and Invoice # only while a license has a single invoice number; with several, the cell shows a count and the list is edited in License Details.",
          "Column Categories includes the document-count Docs column. Bulk selection applies only to the displayed page and clears when filtering or pagination hides selected rows.",
          "Required evidence counts toward completeness only while its managed file is available. Missing-file metadata remains visible for recovery but does not make a license complete.",
          "Use the control beside Total PO Value in License Details to set, edit, or clear a manual PO override. New licenses joining that PO inherit the override; moving a license to another PO adopts the destination PO's value instead.",
          "For separately tracked maintenance, License Details can create a new maintenance record or link an existing maintenance record from a compact searchable list. One maintenance record can be linked to several eligible parents.",
          "Every maintenance linking dialog searches LT ref, publisher, description, PO number, contract number, dates and the licenses a record already covers. A record that already covers another license is marked Currently covers and asks for confirmation before covering one more. Retired records are hidden, with a count and a Show option.",
          "To change a license into a maintenance record, choose Maintenance as the License Type in Edit and pick Maintenance for, the license it covers. When editing a perpetual, OEM, or Freeware / Open Source license and choosing Separately tracked, you can also link an existing maintenance record in the same step.",
          "When a maintenance record is linked to several parents, its Relationships section lists every linked parent license.",
          "Disabling a shared maintenance link clears the selected parent only. The maintenance record remains active while it is still linked to another parent.",
          "Coverage History preserves prior included-maintenance and maintenance-contract periods when a new active record replaces them. Retired maintenance records remain historical and cannot be selected for a new active link.",
          "Deleting a license permanently removes its license-owned documents. Active renewal or procurement relationships still block deletion; cancelled renewal history is retained with the deleted predecessor reference removed. Shared maintenance is reassigned to a remaining parent, or retired when no parent remains.",
        ],
      },
    ],
  },
  {
    id: "csv-import",
    category: "Feature reference",
    title: "CSV import",
    summary: "Bulk-load license records from LicenseTrack templates or exported spreadsheet data.",
    sections: [
      {
        heading: "How it works",
        body: [
          "CSV Import analyzes headers and sample values before anything is written. Native Import automatically recognizes existing custom fields by their stable cf_* key or an unambiguous field name. If a file needs manual mapping, the mapping step lets you assign columns to native or existing custom fields; admins can also create a new custom field.",
          "The import number format defaults to the user's personal format and is shown as a rendered example: 1,234.50, 1.234,50, or 1 234,50. It can be overridden for one file without changing the account preference.",
          "Preview classifies each row, surfaces warnings, checks for duplicates, and lets you skip or restore rows before confirmation.",
          "When the preview contains inferred maintenance parents or possible duplicates, LicenseTrack shows a warning summary and requires explicit acknowledgement before importing. A value LicenseTrack cannot read (an unknown type or metric, a bad date or number) no longer stops the row: it is left out, an unknown type or metric becomes Other / Unknown, and a line in the license notes records what was skipped.",
          "The counts above the preview table are filters: click one to show only its rows, and click it again or click Rows found to show all rows.",
          "Preview columns can be hidden temporarily for easier review. Unresolved maintenance parents use a searchable picker, and the collapsible reference-data review supports bulk decisions for possible duplicates before individual exceptions are handled.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "When an LT Ref column is present, Native and External Tool imports offer an auto-enabled option to update the current matching record instead of creating a duplicate. Turning it off keeps create-only behavior.",
          "CSV files exported from LicenseTrack can be adjusted in Excel and re-imported. The importer tolerates common Excel rewrites such as changed quoting, delimiter hints, and localized number formatting when the correct import number format is selected.",
          "Request date, purchase date, procurement reference, parent LT Ref, and secondary contacts are importable fields. Secondary Contacts can receive more than one mapped source column, such as application owner and technical owner email fields.",
          "Renewable and Type Description are exported and importable. Renewable accepts Yes or No and is kept only for Service and Other rows; a blank cell leaves the row one-off. An Other row without a Type Description imports with a warning to add one later.",
          "The Contact Email column is the Supplier Contact. Supplier Contact and the older Publisher Contact header both import into it.",
          "Legacy PO Price is stored compatibility data only. Importing or mapping that field does not set the shared manual Total PO Value override; overrides must be reviewed and entered by an editor or admin in License Details.",
          "Maintenance parent references must resolve before import, unless LicenseTrack can infer a clear parent from the same file. Imports create one primary parent link per maintenance row; additional shared parent links can be added afterward from License Details.",
          "If a maintenance row cannot resolve its parent during preview, choose an existing eligible parent license from the row action before importing.",
          "Maintenance create rows can use importer defaults or same-file parent inference, link an existing eligible parent, or choose Import as legacy unlinked maintenance when the original purchase is unavailable. The bulk legacy action shows its affected-row count. Legacy imports require warning acknowledgement; update-mode imports cannot unlink an existing maintenance record.",
          "License Details visibly marks legacy-unlinked maintenance. Editors and admins can select an eligible parent later; linking clears the exception and establishes the normal maintenance relationship. The internal flag is not accepted in ordinary create or update API payloads.",
          "Far-future end dates such as 2099 are treated as perpetual license indicators instead of row errors.",
          "When an external export has purchase quantity, quantity-per-unit, and effective quantity columns, map Purchase Quantity and Quantity per Unit to their native fields. Effective Quantity is accepted as source data and is recalculated from stored values after import.",
          "Flexera Purchase Type values are normalized where possible: Software Subscription maps to Subscription, Software Maintenance maps to Maintenance, Software Baseline and Software map to Perpetual, and Service maps to Service.",
          "Flexera metric values such as Named User, SaaS User, Concurrent User, Device, Microsoft Server Core, and Processor map to LicenseTrack metrics. Core Points, Processor Points, and Credits map to Points / Credits; Node Locked maps to Per Installation. A metric that names a CAL and exactly one of user or device, such as Microsoft User CAL, becomes User CAL or Device CAL. Custom Metric, Unknown, and Other map to Other / Unknown.",
          "Flexera-style boolean columns such as Includes Maintenance or Purchase Includes Support map true-like values to Maintenance Coverage: Included.",
          "For perpetual, OEM, or freeware rows with included maintenance, imported Effective/Expiry dates become maintenance coverage dates while the license itself remains non-expiring. If no maintenance cost column is mapped, LicenseTrack defaults maintenance cost from the line total and warns you to verify it is not the perpetual acquisition value.",
          "An included-maintenance end date in the past produces an acknowledgement-required expired-maintenance warning; it does not by itself classify a perpetual, OEM, or freeware parent as legacy.",
          "Weak fallback headers such as Item do not override a real Software Description column. Duplicate recognized columns remain available for manual mapping.",
          "Currency defaults are reported as informational warnings; by themselves they do not require acknowledgement.",
          "CSV imports are audited with inserted, updated, skipped, error, warning-summary, custom-field failure, and acknowledgement details.",
          "For non-maintenance rows, parent_license_ref is treated as a renewal predecessor reference.",
          "license_ref is a chain identity, not a unique row key. Renewal successors inherit the predecessor's reference, so the same license_ref can appear on more than one row across a renewal chain. Use the record id from exports or API responses when you need to identify a specific database row.",
          "Saved mapping profiles are shared: editors can load them, while admins can create, rename, replace, or delete them.",
          "Export Full Data uses stable custom-field keys as CSV headers, so custom values can be edited and re-imported through Native Import even if a field's display name is later changed.",
        ],
      },
    ],
  },
  {
    id: "documents",
    category: "Feature reference",
    title: "Documents and evidence",
    summary: "Understand license-owned documents, procurement evidence, and document sharing rules.",
    sections: [
      {
        heading: "Document scopes",
        body: [
          "License-owned documents attach to one license. During manual or pending-order conversion, Quote, Purchase Order, Invoice, EULA, and Entitlement uploads can each be assigned to one resulting license.",
          "Shared pending-order documents attach to that pending order and appear on its resulting licenses. New direct/manual uploads explicitly marked Shared can also appear across licenses with the same trimmed PO number.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "Pending-order identity takes precedence over PO metadata, so unrelated pending orders never share evidence because their PO numbers match. Same-PO sharing applies only to newly explicit Shared uploads for direct/manual licenses; existing documents are not moved or backfilled.",
          "Conversion defaults Quote, Purchase Order, and Invoice to shared scope, and EULA and Entitlement to one license. A Single / Shared switch controls the staged files in each category.",
          "A shared conversion document is visible on every license from the same pending order or manual creation batch; a specific-license document is visible only on its selected license.",
          "If the optional document upload fails after a manual batch is saved, retry the attachment from the first license's Documents section; do not submit the licenses again.",
          "A file payload may be exactly as large as the configured upload limit. Anything larger is rejected; multipart request overhead is checked separately.",
          "Documents are stored on the server filesystem under the configured storage path.",
          "PDF license and procurement documents can be previewed from License Details while the details panel stays usable. Download remains available.",
          "Before upload, supported PDF, PNG/JPEG, and plain-text files can be previewed beside sourcing, pending-order, conversion, and Add License forms. Other permitted file types can still be uploaded without an in-form preview.",
          "Collapsing the Documents controls leaves the selected staged-file or stored-document preview open, including its expanded state.",
          "If a database-only restore is used before document storage is restored, document records remain visible and affected rows are marked File missing or Storage unavailable until the managed files are available again.",
          "Editors and admins can request document processing from the document row when an active document processor webhook is configured and a document.processing integration capability is available. This sends an audited event for configured integrations; LicenseTrack does not process the document by itself, and this is not an Official Extension action.",
          "When an external processor submits suggested values, pending suggestions appear in the Documents section. Editors and admins can compare current and suggested values, accept selected fields, or reject the result without changing the license.",
          "Database backups do not include uploaded documents.",
        ],
      },
    ],
  },
  {
    id: "contracts",
    category: "Feature reference",
    title: "Contracts",
    summary: "Group agreement records by publisher, link licenses, and organize contract documents.",
    sections: [
      {
        heading: "How it works",
        body: [
          "Contracts keep agreement-level information separate from individual license evidence. Each contract records its publisher and contract number and can be linked to one or more license records.",
          "Contract numbers are matched case-insensitively, so CN-123 and cn-123 are treated as the same contract identity.",
          "Contract documents can be organized into folders so amendments, schedules, signatures, and supporting material remain grouped with the agreement rather than one license row.",
          "Select a contract PDF to preview it beside the contract information and document list. The panes scroll independently on wide screens and stack on narrow screens.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "Contract files belong on the contract record; invoices, quotes, purchase orders, EULAs, and entitlement evidence normally belong to license or procurement document scopes.",
          "Deleting a contract removes its stored contract documents and unlinks affected licenses; the license records themselves remain.",
          "Contract document folders are organizational only and do not change record access permissions.",
          "Viewer visibility follows the licenses and departments the viewer is allowed to see, using case-insensitive contract-number matching.",
        ],
      },
    ],
  },
  {
    id: "reports",
    category: "Feature reference",
    title: "Reports",
    summary: "See how portfolio analytics, spend totals, forecasts, and exports are calculated.",
    sections: [
      {
        heading: "How it works",
        body: [
          "Reports combines a server-computed portfolio annual-cost rollup with client-side analysis of visible license records. Viewer users only see reporting data for their assigned departments.",
          "The date-range filter includes license records whose terms overlap the selected range. Filters apply across spend, publisher and vendor overview, portfolio health, forecast, and renewal calendar.",
          "Date-only license values are treated as local calendar dates, so records on quarter or year boundaries stay in the expected period regardless of browser UTC offset.",
          "The Upcoming, Active, Expiring, and Expired counters reflect the currently filtered report rows. Upcoming is separate from Active. The portfolio annual-cost chip remains a portfolio-wide active recurring-cost rollup.",
        ],
      },
      {
        heading: "Calculation notes",
        bullets: [
          "Spend by License sums calculated license-line values. Spend by PO Value groups lines by PO number, uses a manual PO override once when present, and otherwise sums the calculated lines. Licenses without a PO number are counted individually.",
          "The Difference metric shows PO value minus license-line spend. Manual PO overrides contribute to PO-value spend but are not allocated across license lines or included in forecasts. In a selected date range, an override is shown as the full PO value because no line-level time allocation exists.",
          "Lifecycle budget groups per-license calculated value into active, expiring, and expired records using the same status as License Overview. Upcoming records are counted separately in the summary and stay out of active budget until their start date arrives. These detailed license reports retain the legacy stored PO value as a fallback when line pricing is missing; manual PO overrides are never used as that fallback.",
          "The Publisher & Vendor Overview combines a publisher chart with a sortable publisher/supplier table using the same calculated-value rule.",
          "Recurring annual cost covers active subscription, SaaS, maintenance, and current paid included maintenance on supported parents. Full-term views annualize recurring records with terms longer than one year. Selected report ranges allocate recurring cost by overlapping days, so an 18-month record contributes the first 12 months to a one-year range and the remaining 6 months to the following range.",
          "The budget forecast excludes upcoming, expired, retired, renewed, and legacy records. A pending renewal remains in the current recurring baseline until its existing term expires.",
          "The department filter is searchable and scrollable for large department lists.",
          "Report sections start collapsed and remember their expanded state for the browser session. Detailed recurring-cost and publisher/supplier tables have their own compact searches and result counts.",
          "Perpetual Licenses & Maintenance compares perpetual acquisition value with included or separately tracked maintenance and flags missing coverage values or records without combining currencies.",
          "Purchase Order Value Tracker shows each PO and currency with its authoritative PO value, priced license-line value, and difference. Manual overrides are used once; lines without a PO remain individually counted.",
          "The renewal calendar covers the next four configured fiscal quarters and excludes upcoming, expired, and renewed records.",
          "Records without usable pricing are counted but excluded from calculated totals.",
          "PDF export captures the visible report sections.",
        ],
      },
    ],
  },
  {
    id: "admin-operations",
    category: "Admin and operations",
    title: "Admin and operations",
    summary: "Configure users, settings, notifications, authentication, database backup, restore, portfolio reset, and audit controls.",
    sections: [
      {
        heading: "Admin areas",
        body: [
          "Admins manage users, roles, viewer department scope, download permission, global settings, SMTP, OIDC, mandatory fields, database backup settings, restore, portfolio reset, and audit history.",
          "Admin Settings is grouped into General, Data Management, Integrations, and Operations. Data Management contains canonical Companies and Cost Centres, plus license and import configuration.",
          "Reference data uses canonical IDs and keeps display-name mirrors synchronized for compatibility. Names and aliases are normalized for matching; viewer department access uses canonical cost-centre assignments while preserving the existing name-based API shape.",
          "My Settings remains user-specific and covers personal preferences such as display currency, number/date/time formats, time zone, appearance, and saved license views.",
          "Appearance in My Settings also has a per-user option to show or hide the Portfolio overview in the sidebar (shown by default).",
          "Admin Settings > General > Sign-in Sessions sets how many minutes without activity sign everyone out (30 by default, 5 to 1440). A new value applies to everyone straight away, so lowering it can sign out people who are currently signed in. The minimum password length (12 characters by default) is a server-wide setting that an administrator changes through the settings API; it has no screen.",
          "Admin Settings > General > Archive Mode turns LicenseTrack into a record of finished purchases. Licenses, documents, contracts, CSV import and export, reports, backups and the audit log keep working. Alert emails, the bell and the Notifications page stop, and Sourcing, Pending Orders and Renewals are hidden; old links to them open License Overview. No license shows as Expiring: it is Active until its end date and Expired after it, without the red warning. Link Existing Successor stays, so a new term can still follow the old one. Email Supplier still opens your own mail program.",
          "Archive mode can only be turned on when no sourcing request, pending order or renewal is open; LicenseTrack lists what is still open. Turning it off brings everything back, including the previous email setting. Alerts start again, and LicenseTrack may send a large batch of emails for everything that is now due.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "At least one active local admin must always exist.",
          "Restoring a backup made before archive mode was turned on turns it off again, and alerts start again.",
          "The first admin is the protected break-glass admin.",
          "Each login has its own session. Logout and inactivity expiry revoke that session without signing out other devices. Browser tabs share activity, including panel scrolling. Upgrading from a version before 1.1.22 requires existing browser sessions to sign in again.",
          "SMTP passwords and OIDC client secrets are stored encrypted and returned as masked placeholders.",
          "That encryption, webhook signing secrets, and API tokens all depend on the server's JWT_SECRET. If the server operator changes it, enter the SMTP password and OIDC client secret again, create new API tokens, and re-create webhook endpoints. Keep a copy of JWT_SECRET with the backups.",
          "Changing mandatory fields immediately changes completeness calculations when records are reloaded.",
          "The expiry alert window controls expiry presentation and notifications across the app. The separate Renewals setting controls when initiation and Link Existing Successor become available; until explicitly configured, it inherits the expiry alert value.",
          "The notice deadline alert window is separate and controls manager reminders for manually entered license notice dates.",
          "New installations require PO number, invoice number, and budget owner for completeness. Other requirements are opt-in, and admins can change any of them. Upgrading never changes the stored requirements of an existing installation.",
          "Renewals settings hold one high-value threshold per currency. Your display currency and every currency with a threshold are shown; the rest sit behind Show other currencies. Leave a currency blank to never flag it. Upgrading copies an earlier single threshold to the first admin's display currency, or EUR when none is set.",
          "Completeness & Flags includes a per-license Renewal notifications toggle. It is enabled by default and can be turned off for active licenses that should not send expiry emails, without removing the budget owner email or marking the record retired or legacy.",
          "Number-format choices are labeled by the rendered pattern instead of a country. CSV Import starts with that personal choice but can override it for one source file.",
        ],
      },
    ],
  },
  {
    id: "notifications",
    category: "Admin and operations",
    title: "Notifications and email",
    summary: "Configure renewal alerts, recipients, delivery timing, and per-license suppression.",
    sections: [
      {
        heading: "How it works",
        body: [
          "The daily notification run evaluates visible lifecycle, notice deadline, and completeness conditions, creates in-app notifications, and optionally sends SMTP email when email notifications are enabled.",
          "Admins configure the expiration alert window, notice deadline alert window, notification hour, manager digest recipient, allowed recipient domains, SMTP settings, and email template text. A test email checks SMTP without running the full notification workflow.",
          "A non-exempt eligible license is incomplete whenever its completeness is below 100%. Upcoming licenses may still be incomplete, but expiry and notice alerts wait until the license is active.",
          "Included maintenance on perpetual, OEM, and Freeware / Open Source licenses raises Maintenance Ending and Maintenance Expired alerts on the same window as license expiry. These go to the in-app list, the manager digest and the budget owner, like license expiry alerts; the budget owner's email marks those rows Maintenance and shows the maintenance dates. Switching to a separately tracked maintenance record ends them.",
          "When Public app URL is set in Admin > Notifications, notification emails link each license to its page, for example https://licenses.example.com/licenses/123. Leave it empty to send emails without links.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "Renewal emails require a budget-owner email and an enabled Renewal notifications flag on the license.",
          "Notice deadline reminders go to the configured manager digest recipient, not the budget owner.",
          "The manager digest is sent when it contains incomplete-license items, even when there are no expiry or notice items in that run.",
          "Handled notice dates are excluded from notice alerts and manager digests until the notice date changes.",
          "One-off Service and Other records do not raise expiring or expired alerts; they are retired automatically after their end date.",
          "The notification hour is in UTC, not your personal time zone. Hour 0 means midnight UTC; it is a valid setting rather than a fallback to the default hour.",
          "The run starts within about a minute of the configured hour. If LicenseTrack was stopped at that time, the run is caught up after the next start.",
          "The per-license Renewal notifications toggle suppresses expiry email for that record without retiring it or removing its owner.",
          "Trigger notifications now runs the real notification workflow and can send real messages; use Send test email for SMTP-only validation.",
          "The allowed-domain list applies to scheduled and manually triggered notification recipients.",
          "Admin Settings records whether the latest run succeeded, was partial, blocked, failed, skipped, or found no work. A partial or failed scheduled attempt needs a manual retry after configuration is corrected.",
        ],
      },
    ],
  },
  {
    id: "audit-log",
    category: "Admin and operations",
    title: "Audit log",
    summary: "Search and export authentication, configuration, document, and record-change history.",
    sections: [
      {
        heading: "How it works",
        body: [
          "The audit log records security-sensitive and data-changing events, including authentication, user and settings changes, procurement and license mutations, document amendments, backup and restore actions, API-token activity, and webhook-related events.",
          "Admins can search and filter the log, inspect structured event detail, and export results for investigation or retention outside LicenseTrack.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "API-token changes record both the owning admin and token identity so integration activity can be isolated.",
          "Contract-document uploads and deletions are audited with the contract, document, folder when applicable, filename, and actor context.",
          "Direct license custom-field changes are audited with normalized before-and-after values. Submitting the same values does not add a misleading event.",
          "Webhook events are derived from durable audited product events rather than UI clicks.",
          "Audit retention is configurable. Export records before pruning when policy requires longer retention.",
          "The audit log supports investigation but does not replace centralized application and reverse-proxy logs.",
        ],
      },
    ],
  },
  {
    id: "backup-restore",
    category: "Admin and operations",
    title: "Database backup and restore",
    summary: "Create SQLite database snapshots and restore database rows with a pre-restore safety snapshot.",
    sections: [
      {
        heading: "How it works",
        body: [
          "LicenseTrack uses SQLite online backup to create a consistent database snapshot, compresses it, stores it in the configured database backup directory, and prunes old database backups according to retention settings.",
          "Restore offers two sources: select a validated archive already stored in the configured server backup directory, or upload an off-host archive from the administrator's computer.",
          "An uploaded archive cannot be larger than the configured upload size limit (20 MB unless the server operator changed it). For a larger archive, copy it into the server backup directory and restore it from the server list.",
          "During a routine database restore, LicenseTrack validates the SQLite database, creates a pre-restore database safety snapshot, replaces the live database, and may restart the process depending on server configuration.",
          "A database-only restore preserves database records and configuration only. Managed document metadata may point at files that are not yet restored, unavailable, or in a misconfigured storage path; LicenseTrack reports those files as missing or unavailable instead of deleting metadata.",
          "Portfolio-recovery and pre-restore safety archives contain managed documents as well. LicenseTrack creates a fresh database-and-document safety archive, restores both data stores, and rolls document folders back if database restoration fails.",
        ],
      },
      {
        heading: "Important",
        bullets: [
          "Routine application database backups include the database only.",
          "The daily database backup hour is in UTC, not your personal time zone. Hour 0 means midnight UTC; it is a valid setting rather than a fallback to the default hour.",
          "The scheduled backup starts within about a minute of the configured hour. If LicenseTrack was stopped at that time, the backup is caught up after the next start.",
          "A restored database only keeps its stored SMTP, OIDC and webhook secrets and its API tokens when the server uses the same JWT_SECRET as when the backup was made.",
          "Uploaded documents are data files on disk and must be backed up separately from the storage directory or full data volume.",
          "The database backup directory must exist or have a creatable parent path.",
          "Server restore accepts only archives listed from the configured backup directory; arbitrary server paths are never accepted.",
        ],
      },
      {
        heading: "Reset portfolio data",
        body: [
          "Reset Portfolio Data is intended for clearing imports and test activity before go-live. It deletes current and historical licenses, sourcing requests and items, pending orders, contracts, associated documents, processing results, webhook delivery history, and prior audit events.",
          "Before deletion, LicenseTrack creates and verifies a separate recovery archive containing a WAL-safe database snapshot plus managed license, sourcing, procurement, and contract documents. The reset is blocked if this archive cannot be created. That server-side archive can later be selected in Restore Database to recover both database rows and managed documents.",
        ],
        bullets: [
          "Users, roles, personal and global settings, custom-field definitions, import mappings, canonical organizations and cost centres (including aliases), API tokens, webhook definitions, integrations, Official Extensions, and existing backup files are preserved.",
          "The next generated license reference restarts at LT-REF-00001. Internal database IDs are not reset.",
          "The prior audit log is replaced by one system.portfolio_reset event containing the archive name and deleted record counts.",
          "Only an admin session can execute the reset, and the exact RESET PORTFOLIO confirmation phrase is required.",
        ],
      },
    ],
  },
  {
    id: "api-tokens",
    category: "Admin and operations",
    title: "API tokens and integrations",
    summary: "Create scoped bearer tokens for scripts, automation, and system integrations.",
    sections: [
      {
        heading: "How it works",
        body: [
          "Admins create API tokens from Admin Settings. Each token has a name and one or more scopes that control which route families it can use.",
          "Use API tokens as bearer credentials for machine-to-machine calls, for example Authorization: Bearer lt_...",
          "License read responses include customFields inline, including each field definition and stable fieldKey, so integrations can read configured custom-field values from license API results.",
          "Webhook endpoints can be managed from Admin Settings to notify internal systems about audited LicenseTrack events. Receivers should use webhook events as notifications and call the API for current record state.",
          "Integrations and sidecars can declare capabilities such as document.processing through the API. Admin Settings shows their status, version, last-seen time, and any reported error. Capability records are status declarations; they do not load UI or runtime code.",
          "Integration authors should start with docs/extension-authors/overview.md and docs/extension-authors/build-integrations.md for boundaries, scope selection, examples, and operational guidance. Document processor authors should use docs/extension-authors/build-document-processor.md.",
          "Document actions can be used with webhooks so an external service can process a selected uploaded document on demand. The document action appears only when an active webhook subscribes to document_action.requested or all events and a document.processing capability is available.",
          "Document processors can submit extracted values back as pending results. LicenseTrack stores them for review, shows recent processing history, and marks documents that have pending or reviewed processor output. Selected accepted suggestions apply supported license fields and existing custom fields through core update paths.",
          "Document processing suggestions are limited to patchable license fields and existing custom fields. Lifecycle repair fields, procurement conversion state, and internal fields such as id and license_ref are never accepted. If a suggestion targets an excluded field, the entire accept call fails without applying any suggestion.",
          "LicenseTrack does not support arbitrary third-party in-process packages, runtime React loading, or arbitrary modal/page injection. Custom automation should use API tokens, webhooks, and sidecars.",
          "When enabled by the server operator, Admin Settings can show Official Extensions published and signed by the LicenseTrack project. Official Extensions run as trusted server code and must be installed only from official LicenseTrack release channels. Developer packages are not verified or supported in production.",
          "If the same processor submits a newer pending result for the same document, older pending results are superseded so reviewers see the latest proposal.",
          "license_ref is a chain identity shared across a renewal successor chain, not a unique row key. Use the record id from API responses when referencing a specific database row in integrations or external systems.",
        ],
      },
      {
        heading: "Important",
        bullets: [
          "Copy and save the raw token when it is created. LicenseTrack cannot show it again after dismissal.",
          "Create one token per integration or automation job and grant only the scopes it needs.",
          "Read-only license tokens can read license records but cannot create, update, or delete them.",
          "API tokens are not accepted for admin settings, user management, database backup, restore, authentication, or token-management routes.",
          "For local webhook or sidecar testing, confirm the receiver port is free before using it. If a health check returns 426 Upgrade Required or another unexpected response, choose another port and update the webhook URL.",
          "Revoking a token immediately stops integrations that use it.",
        ],
      },
    ],
  },
  {
    id: "roles-access",
    category: "Admin and operations",
    title: "Roles and access",
    summary: "Understand Admin, Editor, Viewer, department scope, downloads, and authentication behavior.",
    sections: [
      {
        heading: "Roles",
        bullets: [
          "Admin: full access, including users, global settings, database backups, restore, and audit log.",
          "Editor: create, edit, upload, convert, and delete operational records, but no admin settings.",
          "Viewer: read-only access, limited to assigned departments.",
        ],
      },
      {
        heading: "Things to know",
        bullets: [
          "A viewer with no departments assigned sees no records.",
          "Viewer department options are limited to assigned departments that have visible licenses. Exact duplicate department assignments are removed when saved, while different casing remains distinct.",
          "Download permission is controlled per user.",
          "OIDC and local login can coexist.",
          "OIDC users do not have a usable local password unless converted by an admin.",
        ],
      },
    ],
  },
  {
    id: "glossary",
    category: "Glossary",
    title: "Glossary",
    summary: "Common terms used throughout LicenseTrack.",
    sections: [
      {
        heading: "Portfolio terms",
        bullets: [
          "Completeness: the percentage of required license fields and evidence that are present.",
          "Renewal notifications: a per-license flag that controls whether expiry emails are sent for that license. It is enabled by default.",
          "Primary invoice: the first invoice number on a license. It is the value shown in the Registry table and standard exports when multiple invoice numbers are recorded.",
          "Predecessor: the existing license being renewed.",
          "Successor: the license record created by completing a renewal.",
          "Procurement bundle: pending-order-scoped evidence shared by licenses from the same pending order.",
          "Procurement reference: an optional internal request, approval, or purchasing-process number that can be tracked before or alongside a formal PO number.",
          "Supplier contact: whoever you bought from - the reseller, or the publisher for a direct purchase.",
          "Included maintenance: maintenance bought as part of a license rather than as a separate maintenance record. On perpetual, OEM, and Freeware / Open Source licenses it has its own end date and maintenance status.",
          "Renewable Service / Other: a Service or Other record marked to renew like a subscription. Without the mark it is a one-off purchase.",
          "Manual PO total: a total entered for a whole pending order or PO when the quote has no usable line prices. It is shown as the Total PO Value and is never spread across lines.",
          "Procurement trail: the linked source records shown in License Details > History, connecting a license back to its sourcing request, sourcing line, and pending order. Procurement documents remain available in their dedicated document and workflow-history views.",
        ],
      },
      {
        heading: "Workflow terms",
        bullets: [
          "Sourcing request: quote-stage procurement parent.",
          "Sourcing history: the read-only converted/cancelled sourcing table shown below active sourcing when History is enabled.",
          "Pending order: purchase-stage procurement parent. It can exist before the formal PO number is known, but final conversion to active licenses requires that PO number.",
          "Pending order history: the read-only converted/cancelled PO table shown below active pending orders when History is enabled.",
          "Coterm renewal: a renewal that aligns several predecessor licenses to one successor period.",
          "Break-glass admin: the protected local admin account retained for recovery.",
        ],
      },
    ],
  },
];

const CATEGORY_ORDER = ["Workflows", "Feature reference", "Admin and operations", "Glossary"];

function articleText(article) {
  return [
    article.title,
    article.summary,
    article.category,
    ...article.sections.flatMap((section) => [
      section.heading,
      ...(section.body ?? []),
      ...(section.bullets ?? []),
    ]),
  ].join(" ").toLowerCase();
}

function searchScore(article, q) {
  if (!q) return 0;
  const title = article.title.toLowerCase();
  const summary = article.summary.toLowerCase();
  if (title === q) return 0;
  if (title.includes(q)) return 1;
  if (summary.includes(q)) return 2;
  return 3;
}

export default function HelpPage() {
  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [selectedId, setSelectedId] = useState("procurement-flow");

  const filteredArticles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HELP_ARTICLES.filter((article) => {
      const categoryMatch = selectedCategory === "All" || article.category === selectedCategory;
      const searchMatch = !q || articleText(article).includes(q);
      return categoryMatch && searchMatch;
    }).sort((a, b) => searchScore(a, q) - searchScore(b, q));
  }, [query, selectedCategory]);

  const selectedArticle = useMemo(() => {
    return filteredArticles.find((article) => article.id === selectedId) ?? filteredArticles[0] ?? HELP_ARTICLES[0];
  }, [filteredArticles, selectedId]);

  const categoryCounts = useMemo(() => {
    return HELP_ARTICLES.reduce((counts, article) => {
      counts[article.category] = (counts[article.category] ?? 0) + 1;
      return counts;
    }, {});
  }, []);

  return (
    <>
      <div className="page-header help-header">
        <div>
          <h2>Help Center</h2>
          <p>Workflow guidance, feature notes, and operating caveats for this LicenseTrack install.</p>
        </div>
        <div className="help-search-wrap">
          <Icon name="search" size={14} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search help..."
            aria-label="Search help"
          />
        </div>
      </div>

      <div className="help-layout">
        <aside className="help-rail" aria-label="Help categories">
          <button
            type="button"
            className={`help-category${selectedCategory === "All" ? " active" : ""}`}
            onClick={() => setSelectedCategory("All")}
          >
            <span>All</span>
            <span>{HELP_ARTICLES.length}</span>
          </button>
          {CATEGORY_ORDER.map((category) => (
            <button
              key={category}
              type="button"
              className={`help-category${selectedCategory === category ? " active" : ""}`}
              onClick={() => setSelectedCategory(category)}
            >
              <span>{category}</span>
              <span>{categoryCounts[category] ?? 0}</span>
            </button>
          ))}
        </aside>

        <section className="help-list" aria-label="Help articles">
          {filteredArticles.length === 0 ? (
            <div className="help-empty">
              <Icon name="info" size={18} />
              <span>No help articles match that search.</span>
            </div>
          ) : (
            filteredArticles.map((article) => (
              <button
                key={article.id}
                type="button"
                className={`help-card${selectedArticle.id === article.id ? " active" : ""}`}
                onClick={() => setSelectedId(article.id)}
              >
                <span className="help-card-kicker">{article.category}</span>
                <span className="help-card-title">{article.title}</span>
                <span className="help-card-summary">{article.summary}</span>
              </button>
            ))
          )}
        </section>

        <article className="help-article">
          <div className="help-article-kicker">{selectedArticle.category}</div>
          <h3>{selectedArticle.title}</h3>
          <p className="help-article-summary">{selectedArticle.summary}</p>

          {selectedArticle.sections.map((section) => (
            <section key={section.heading} className="help-article-section">
              <h4>{section.heading}</h4>
              {(section.body ?? []).map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              {section.bullets && (
                <ul>
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </article>
      </div>
    </>
  );
}
