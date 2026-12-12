import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../api/settings.js", () => ({
  updateGlobalSettings: vi.fn(),
}));

import { updateGlobalSettings } from "../api/settings.js";
import Sidebar from "../components/layout/Sidebar.jsx";
import TopBar from "../components/layout/TopBar.jsx";
import LicenseStatusFilter from "../components/pages/licenses/LicenseStatusFilter.jsx";
import RenewalWorkflowSection from "../components/licenses/detail/RenewalWorkflowSection.jsx";
import ArchiveModeSection, { ARCHIVE_MODE_OFF_WARNING } from "../components/settings/sections/ArchiveModeSection.jsx";
import { ArchiveModeContext } from "../hooks/useArchiveMode.js";
import { ARCHIVE_HIDDEN_PAGES, isPageAvailable } from "../utils/appRoutes.js";
import { normalizeGlobalSettings, normalizePublicGlobalSettings } from "../utils/settingsNormalizer.js";

function inArchiveMode(ui, archiveMode = true) {
  return <ArchiveModeContext.Provider value={archiveMode}>{ui}</ArchiveModeContext.Provider>;
}

function sidebar(archiveMode) {
  return inArchiveMode(
    <Sidebar
      page="licenses"
      setPage={vi.fn()}
      setSelectedId={vi.fn()}
      currentUser={{ role: "admin" }}
      collapsed={false}
      onToggleCollapse={vi.fn()}
      stats={{ active: 4, upcoming: 2, pending: 1, expiring: 3, expired: 5, renewed: 0, renewalInProgress: 1 }}
    />,
    archiveMode,
  );
}

describe("archive mode pages", () => {
  test("hides sourcing, orders, renewals and notifications only in archive mode", () => {
    for (const page of ARCHIVE_HIDDEN_PAGES) {
      expect(isPageAvailable(page, true)).toBe(false);
      expect(isPageAvailable(page, false)).toBe(true);
    }
    for (const page of ["licenses", "contracts", "reports", "admin", "import", "help"]) {
      expect(isPageAvailable(page, true)).toBe(true);
    }
  });

  test("reads the setting from admin and public settings", () => {
    expect(normalizeGlobalSettings({ archive_mode: true }, {}).archiveMode).toBe(true);
    expect(normalizePublicGlobalSettings({ archive_mode: true }, {}).archiveMode).toBe(true);
    expect(normalizePublicGlobalSettings({}, {}).archiveMode).toBe(false);
  });
});

describe("Sidebar in archive mode", () => {
  test("leaves out the hidden pages and the renewal and expiring counts", () => {
    render(sidebar(true));

    expect(screen.queryByRole("button", { name: /sourcing overview/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pending orders/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^renewals/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /license overview/i })).toBeInTheDocument();
    expect(screen.queryByText("Expiring")).not.toBeInTheDocument();
    expect(screen.queryByText("Renewal in progress")).not.toBeInTheDocument();
    const expiredRow = screen.getByText("Expired").closest(".sb-portfolio-row");
    expect(expiredRow).not.toHaveClass("sb-portfolio-danger");
    expect(within(expiredRow).getByText("5")).toBeInTheDocument();
  });

  test("shows everything when archive mode is off", () => {
    render(sidebar(false));

    expect(screen.getByRole("button", { name: /sourcing overview/i })).toBeInTheDocument();
    expect(screen.getByText("Expiring")).toBeInTheDocument();
    expect(screen.getByText("Expired").closest(".sb-portfolio-row")).toHaveClass("sb-portfolio-danger");
  });
});

test("TopBar has no notification bell in archive mode", () => {
  const props = {
    page: "licenses",
    onNavigate: vi.fn(),
    currentUser: { role: "admin", username: "admin" },
    notifications: [],
    onLogout: vi.fn(),
    perms: { canEdit: true },
    onAddLicense: vi.fn(),
  };
  const { rerender } = render(inArchiveMode(<TopBar {...props} />, false));
  expect(screen.getByRole("button", { name: /^notifications/i })).toBeInTheDocument();

  rerender(inArchiveMode(<TopBar {...props} />, true));
  expect(screen.queryByRole("button", { name: /^notifications/i })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /open help center/i })).toBeInTheDocument();
});

test("License Overview has no Expiring, renewal or maintenance-due filters in archive mode", () => {
  render(inArchiveMode(
    <LicenseStatusFilter statusFilters={["active", "expired"]} setStatusFilters={vi.fn()} setCurrentPage={vi.fn()} />,
  ));

  for (const label of ["Expiring", "Renewal in progress", "Maintenance due"]) {
    expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument();
  }
  for (const label of ["Active", "Expired", "Complete", "Incomplete"]) {
    expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
  }
  expect(screen.getByRole("button", { name: "Expired" })).toHaveClass("lp-chip-muted");
});

describe("License Details renewal box in archive mode", () => {
  function renderBox(canEdit = true) {
    const endDate = new Date();
    endDate.setDate(endDate.getDate() + 10);
    const license = {
      id: 20,
      publisherName: "Acme",
      softwareDescription: "Widget",
      licenseType: "subscription",
      budgetOwnerEmail: "owner@example.com",
      endDate: endDate.toISOString().slice(0, 10),
      lifecycleStatus: null,
      renewedToId: null,
      renewedFromId: null,
      retired: false,
    };
    const onLinkExistingSuccessor = vi.fn();
    const { container } = render(inArchiveMode(
      <RenewalWorkflowSection
        license={license}
        perms={{ canEdit }}
        exp={{ status: "active", days: 10 }}
        allLicenses={[license]}
        sourcingItems={[]}
        pendingOrders={[]}
        globalSettings={{ notificationDays: 30, renewalActionDays: 30 }}
        userSettings={{}}
        onCreateRenewal={vi.fn()}
        onLinkExistingSuccessor={onLinkExistingSuccessor}
        setToast={vi.fn()}
      />,
    ));
    return { container, onLinkExistingSuccessor };
  }

  test("offers linking the next term but not starting a renewal", () => {
    const { onLinkExistingSuccessor } = renderBox();

    expect(screen.queryByRole("button", { name: /initiate renewal/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /link existing successor/i }));
    expect(onLinkExistingSuccessor).toHaveBeenCalled();
  });

  test("shows nothing to read-only users", () => {
    const { container } = renderBox(false);

    expect(container).toBeEmptyDOMElement();
  });
});

describe("ArchiveModeSection", () => {
  beforeEach(() => updateGlobalSettings.mockReset());

  function sectionProps(archiveMode, overrides = {}) {
    return {
      isOpen: true,
      isDirty: false,
      onToggle: vi.fn(),
      markDirty: vi.fn(),
      clearDirty: vi.fn(),
      globalSettings: { archiveMode },
      setGlobalSettings: vi.fn(),
      onError: vi.fn(),
      onToast: vi.fn(),
      navGuard: null,
      ...overrides,
    };
  }

  test("turns archive mode on without a warning", async () => {
    updateGlobalSettings.mockResolvedValue({ data: { archive_mode: true }, error: null });
    const props = sectionProps(false);
    const { rerender } = render(<ArchiveModeSection {...props} />);

    fireEvent.click(screen.getByRole("switch", { name: "Archive mode" }));
    expect(props.markDirty).toHaveBeenCalledWith("archiveMode");
    rerender(<ArchiveModeSection {...props} isDirty />);
    fireEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() => expect(updateGlobalSettings).toHaveBeenCalledWith({ archive_mode: true }));
    expect(screen.queryByText(ARCHIVE_MODE_OFF_WARNING)).not.toBeInTheDocument();
    expect(props.onToast).toHaveBeenCalledWith("Archive mode is on.", "info");
  });

  test("shows the refusal when work is still open", async () => {
    const refusal = "Finish or cancel open work before turning on archive mode (pending orders: 2).";
    updateGlobalSettings.mockResolvedValue({ data: null, error: refusal });
    const props = sectionProps(false);
    const { rerender } = render(<ArchiveModeSection {...props} />);

    fireEvent.click(screen.getByRole("switch", { name: "Archive mode" }));
    rerender(<ArchiveModeSection {...props} isDirty />);
    fireEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() => expect(props.onError).toHaveBeenCalledWith(refusal));
    expect(props.setGlobalSettings).not.toHaveBeenCalled();
  });

  test("asks before turning archive mode off and warns about the email batch", async () => {
    updateGlobalSettings.mockResolvedValue({ data: { archive_mode: false }, error: null });
    const props = sectionProps(true);
    const { rerender } = render(<ArchiveModeSection {...props} />);

    fireEvent.click(screen.getByRole("switch", { name: "Archive mode" }));
    rerender(<ArchiveModeSection {...props} isDirty />);
    fireEvent.click(screen.getByRole("button", { name: /save/i }));

    expect(screen.getByText(ARCHIVE_MODE_OFF_WARNING)).toBeInTheDocument();
    expect(updateGlobalSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(updateGlobalSettings).toHaveBeenCalledWith({ archive_mode: false }));
  });
});
