import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import PreviewStep from "../components/csv-import/PreviewStep.jsx";
import { useCSVImportPreview } from "../hooks/useCSVImportPreview.js";
import { IMPORT_ROW_FILTERS, countImportRows, filterImportRows } from "../utils/importRowFilters.js";

const row = (rowNumber, overrides = {}) => ({
  rowNumber,
  publisherName: "Acme",
  softwareDescription: `Product ${rowNumber}`,
  licenseType: "subscription",
  importStatus: "active",
  validationErrors: [],
  warnings: [],
  duplicateWarnings: [],
  skippedValues: [],
  ...overrides,
});

const ROWS = [
  row(1),
  row(2, { importStatus: "legacy_exempt", endDate: "2020-01-01" }),
  row(3, { importStatus: "legacy_incomplete", endDate: "2020-01-01" }),
  row(4, { importStatus: "error", validationErrors: ["Both publisher_name and software_description are missing"] }),
  row(5, { licenseType: "maintenance", importStatus: "error", validationErrors: ["parent_license_ref='X' does not resolve"] }),
  row(6, { skippedValues: ['skipped License Metric "quantum seat" (not recognised)'] }),
  row(7, { duplicateWarnings: [{ message: "Possible duplicate of LT-0001" }, { message: "Possible duplicate of LT-0002" }] }),
  row(8, { endDateSkipped: true, skippedValues: ['skipped End Date "whenever" (not a date)'] }),
];

const numbers = (rows) => rows.map((r) => r.rowNumber);
const EMPTY = { rowOverrides: {}, skippedRows: new Set() };

describe("import row filters", () => {
  it("assigns each row to the right labels", () => {
    expect(numbers(filterImportRows(ROWS, "active", EMPTY))).toEqual([1, 6, 7, 8]);
    expect(numbers(filterImportRows(ROWS, "legacy", EMPTY))).toEqual([2, 3]);
    expect(numbers(filterImportRows(ROWS, "error", EMPTY))).toEqual([4]);
    expect(numbers(filterImportRows(ROWS, "action", EMPTY))).toEqual([5]);
    expect(numbers(filterImportRows(ROWS, "skippedValues", EMPTY))).toEqual([6, 8]);
    expect(numbers(filterImportRows(ROWS, "skipped", { ...EMPTY, skippedRows: new Set([1]) }))).toEqual([1]);
  });

  it("counts duplicate rows, not duplicate messages", () => {
    expect(countImportRows(ROWS, "duplicates", EMPTY)).toBe(1);
  });

  it("drops a missing-parent row from Action required once a parent action is chosen", () => {
    const state = { rowOverrides: { 5: { action: "import_legacy_unlinked" } }, skippedRows: new Set() };
    expect(countImportRows(ROWS, "action", state)).toBe(0);
    expect(numbers(filterImportRows(ROWS, "legacyUnlinked", state))).toEqual([5]);
    expect(countImportRows(ROWS, "error", state)).toBe(1);
  });

  it("shows every row for an unknown or empty filter", () => {
    expect(filterImportRows(ROWS, null, EMPTY)).toBe(ROWS);
    expect(Object.keys(IMPORT_ROW_FILTERS)).not.toContain("all");
  });
});

function Harness({ rows }) {
  const preview = useCSVImportPreview({
    setStep: vi.fn(), setLoading: vi.fn(), setError: vi.fn(), onImportComplete: vi.fn(), importFormats: {},
  });
  const { setMappedPreviewData } = preview;
  useEffect(() => {
    setMappedPreviewData({
      rows,
      totalRows: rows.length,
      activeCount: rows.filter((r) => r.importStatus === "active").length,
      legacyExemptCount: rows.filter((r) => r.importStatus === "legacy_exempt").length,
      legacyIncompleteCount: rows.filter((r) => r.importStatus === "legacy_incomplete").length,
      errorCount: rows.filter((r) => r.importStatus === "error").length,
      headersMissing: [],
      warningSummary: { hasWarnings: true, skippedValueCount: 2, duplicateWarningCount: 1 },
    });
    // Load once, like a real preview response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!preview.previewData) return null;
  return <PreviewStep {...preview} handleConfirm={vi.fn()} reset={vi.fn()} />;
}

const chip = (name) => screen.getByRole("button", { name: new RegExp(`^${name}: \\d+$`) });
const shownRows = () => screen.getAllByRole("checkbox", { name: /^Select row \d+$/ })
  .map((box) => Number(box.getAttribute("aria-label").replace("Select row ", "")));

describe("PreviewStep filters", () => {
  it("shows only the rows of a pressed label and all rows again on a second press", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    expect(chip("Rows found")).toHaveAttribute("aria-pressed", "true");

    await user.click(chip("Errors"));
    expect(chip("Errors")).toHaveAttribute("aria-pressed", "true");
    expect(shownRows()).toEqual([4]);

    await user.click(chip("Errors"));
    expect(chip("Errors")).toHaveAttribute("aria-pressed", "false");
    expect(shownRows()).toHaveLength(ROWS.length);
  });

  it("labels skipped values and an unreadable end date", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    expect(chip("Values skipped")).toHaveTextContent("2");
    expect(chip("Possible duplicates")).toHaveTextContent("1");

    await user.click(chip("Values skipped"));
    expect(shownRows()).toEqual([6, 8]);
    expect(screen.getByText('skipped License Metric "quantum seat" (not recognised)')).toBeInTheDocument();
    expect(screen.getByText("Not read")).toBeInTheDocument();
  });

  it("Rows found clears the filter", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    await user.click(chip("Legacy"));
    await user.click(chip("Rows found"));
    expect(shownRows()).toHaveLength(ROWS.length);
  });

  it("select-all under Legacy selects only legacy rows, and changing filter clears it", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    await user.click(chip("Legacy"));
    await user.click(screen.getByRole("checkbox", { name: "Select all importable rows" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Skip selected/ }));
    expect(chip("Skipped")).toHaveTextContent("2");

    await user.click(chip("Active"));
    expect(screen.queryByText(/\d+ selected/)).toBeNull();
  });

  it("nothing can be selected under Errors", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    await user.click(chip("Errors"));
    expect(screen.getByRole("checkbox", { name: "Select all importable rows" })).toBeDisabled();
  });

  it("returns to all rows when the last row of the active filter leaves it", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    const duplicateRow = screen.getByRole("checkbox", { name: "Select row 7" }).closest("tr");
    await user.click(within(duplicateRow).getByRole("button", { name: "Skip" }));
    await user.click(chip("Skipped"));
    expect(shownRows()).toEqual([7]);

    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(screen.queryByRole("button", { name: /^Skipped: \d+$/ })).toBeNull();
    expect(chip("Rows found")).toHaveAttribute("aria-pressed", "true");
    expect(shownRows()).toHaveLength(ROWS.length);
  });

  it("toggles with the keyboard", async () => {
    const user = userEvent.setup();
    render(<Harness rows={ROWS} />);
    act(() => chip("Legacy").focus());
    await user.keyboard("{Enter}");
    expect(shownRows()).toEqual([2, 3]);
    await user.keyboard("{Enter}");
    expect(shownRows()).toHaveLength(ROWS.length);
  });
});
