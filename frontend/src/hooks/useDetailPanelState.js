import { useState, useEffect, useRef, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../queryKeys.js";
import { getCompleteness, getExpirationPresentation, normalizeLicense } from "../utils/helpers.js";
import { ROLE_PERMISSIONS } from "../constants/permissions.js";
import {
  getLicense,
  getCoverageHistory,
  getMaintenanceForParent,
  linkMaintenanceToParent,
  markLicenseNoticeHandled,
  patchLicenseField,
  upsertCustomFieldValues,
} from "../api/licenses.js";
import {
  acceptPluginSuggestion,
  listPluginSuggestions,
  rejectPluginSuggestion,
} from "../api/pluginSuggestions.js";
import { useLicenseDocuments } from "./useLicenseDocuments.js";
import { useToast } from "./useToast.js";
import { useCustomFields } from "./useCustomFields.js";
import { useDetailSectionLink } from "./useDetailSectionLink.js";
import { loadOpenSections, saveOpenSections } from "../utils/detailSectionMemory.js";
import { buildCustomFieldValuePayload, customFieldValueMap } from "../utils/customFieldFormValues.js";
import { formatSecondaryContacts, parseSecondaryContacts } from "../utils/secondaryContacts.js";
import { metricDescriptionPayload, typeOptInPayload } from "../utils/licenseTypeRules.js";
import { isMaintenanceParentType } from "../utils/maintenanceCoverage.js";
import { coversConfirmMessage, maintenanceCandidate } from "../utils/maintenanceLinking.js";
import { useAllLicenses } from "./useAllLicenses.js";
import { normaliseInvoiceNumbers, toEditableRows } from "../components/licenses/InvoiceNumberRows.jsx";

const DEFAULT_OPEN_SECTIONS = {
  identity:     true,
  dates:        false,
  maintenance:  false,
  commercial:   false,
  people:       false,
  documents:    false,
  pluginSuggestions: false,
  completeness: false,
  notes:        false,
  customFields: false,
  history:      false,
};

/**
 * Encapsulates all state, effects, handlers, and derived values for DetailPanel.
 * The component itself is left as a pure render layer.
 */
export function useDetailPanelState({
  license,
  onUpdate,
  userSettings,
  globalSettings,
  user,
  onPreviewDocument,
  onRegisterLeaveGuard,
}) {
  const [confirmAction, setConfirmAction] = useState(null);
  const [fieldEdit, setFieldEdit] = useState(null);
  const [invoiceNumbersEdit, setInvoiceNumbersEdit] = useState(false);
  const [secondaryContactsEdit, setSecondaryContactsEdit] = useState(false);
  // The full edit belongs to the license it was opened for. It is only shown
  // and saved while that license is still the selected one, so its values can
  // never reach another record.
  const [editingForId, setEditingForId] = useState(null);
  const editingLicense = editingForId != null && editingForId === license.id;
  const [editFields, setEditFields] = useState({});
  // Snapshot of the form as opened, to tell an untouched edit from a changed one.
  const [editBaseline, setEditBaseline] = useState("");
  // What to do once the user confirms discarding the edit; null when not asking.
  const [pendingLeave, setPendingLeave] = useState(null);
  // Kept out of editFields so it never reaches the update request.
  const [quickLinkMaintenanceId, setQuickLinkMaintenanceId] = useState("");
  const { licenses: allLicenses } = useAllLicenses();
  const queryClient = useQueryClient();
  const [savingLicense, setSavingLicense] = useState(false);
  const [noticeActionBusy, setNoticeActionBusy] = useState(false);
  const [editError, setEditError] = useState(null);
  // Shared by the whole panel: setToast(text, type) shows a message, where type
  // is "success" (default), "warning" or "error"; setToast(null) dismisses it.
  const { toast, showToast, dismissToast } = useToast({ defaultType: "success" });
  const setToast = useCallback((msg, type) => {
    if (msg == null) dismissToast();
    else showToast(msg, type);
  }, [showToast, dismissToast]);

  const [showMaintenanceModal, setShowMaintenanceModal] = useState(false);
  const [maintenanceHistory, setMaintenanceHistory] = useState([]);
  const [coverageHistory, setCoverageHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const latestLicenseIdRef = useRef(license.id);
  const maintenanceRequestRef = useRef(0);
  const pluginSuggestionsRequestRef = useRef(0);
  latestLicenseIdRef.current = license.id;

  // Starts from the sections this user last left open (see detailSectionMemory).
  const userId = user?.id;
  const [openSections, setOpenSections] = useState(() => loadOpenSections(userId, DEFAULT_OPEN_SECTIONS));
  const openSectionsRef = useRef(openSections);
  openSectionsRef.current = openSections;

  const fetchMaintenanceHistory = useCallback(async (id) => {
    if (!isMaintenanceParentType(license.licenseType)) return;
    const targetId = id ?? license.id;
    const requestId = ++maintenanceRequestRef.current;
    setHistoryLoading(true);
    const [{ data }, { data: coverageData }] = await Promise.all([
      getMaintenanceForParent(targetId),
      getCoverageHistory(targetId),
    ]);
    if (requestId !== maintenanceRequestRef.current || latestLicenseIdRef.current !== targetId) return;
    setHistoryLoading(false);
    if (data) setMaintenanceHistory(data);
    if (coverageData) setCoverageHistory(coverageData);
  }, [license.id, license.licenseType]);

  const updateSectionLink = useDetailSectionLink({ license, setOpenSections });

  const toggleSection = (key) => {
    const current = openSectionsRef.current;
    const next = { ...current, [key]: !current[key] };
    openSectionsRef.current = next;
    updateSectionLink(key, next[key]);
    setOpenSections(next);
    saveOpenSections(userId, next);
  };

  useEffect(() => {
    setEditingForId(null);
    setPendingLeave(null);
    maintenanceRequestRef.current += 1;
    setMaintenanceHistory([]);
    setCoverageHistory([]);
    setHistoryLoading(false);
    setShowMaintenanceModal(false);
  }, [license.id]);

  useEffect(() => {
    if (openSections.maintenance) fetchMaintenanceHistory();
  }, [openSections.maintenance, fetchMaintenanceHistory]);

  // Custom fields
  const {
    customFieldValues,
    customFieldDefs,
    setCustomFieldValues,
    refreshCustomFields,
    customFieldsBySection,
    customFieldsLoading,
  } = useCustomFields(license?.id);

  // Document management
  const {
    documents,
    docsLoading,
    uploadingCategory,
    liveDocs,
    docCount,
    docAvailabilitySummary,
    documentActions,
    documentActionBusy,
    processingResults,
    processingResultHistory,
    processingResultsLoading,
    processingRequestPending,
    processingReviewBusy,
    handleFileUpload,
    handleFileRemove,
    handleFileDownload,
    handleFilePreview,
    handleDocumentAction,
    handleAcceptProcessingResult,
    handleRejectProcessingResult,
  } = useLicenseDocuments({
    license,
    onUpdate,
    setConfirmAction,
    setToast,
    onProcessingAccepted: refreshCustomFields,
    onPreviewDocument,
  });

  const [pluginSuggestions, setPluginSuggestions] = useState([]);
  const [pluginSuggestionsLoading, setPluginSuggestionsLoading] = useState(false);
  const [pluginSuggestionReviewBusy, setPluginSuggestionReviewBusy] = useState(null);

  const loadPluginSuggestions = async ({ showLoading = true } = {}) => {
    const licenseId = license.id;
    const requestId = ++pluginSuggestionsRequestRef.current;
    if (showLoading) setPluginSuggestionsLoading(true);
    const { data } = await listPluginSuggestions({ licenseId });
    if (requestId !== pluginSuggestionsRequestRef.current || latestLicenseIdRef.current !== licenseId) return [];
    if (showLoading) setPluginSuggestionsLoading(false);
    if (data) {
      const pending = data.filter((suggestion) => suggestion.status === "pending");
      setPluginSuggestions(pending);
      if (pending.length > 0) {
        setOpenSections((prev) => (
          prev.pluginSuggestions ? prev : { ...prev, pluginSuggestions: true }
        ));
      }
      return pending;
    }
    return [];
  };

  useEffect(() => {
    setPluginSuggestions([]);
    loadPluginSuggestions();
  }, [license.id]); // eslint-disable-line react-hooks/exhaustive-deps -- license-scoped fetch guarded by latestLicenseIdRef

  useEffect(() => {
    const handlePluginSuggestionsChanged = (event) => {
      const eventLicenseId = event?.detail?.licenseId;
      if (eventLicenseId && Number(eventLicenseId) !== Number(license.id)) return;
      loadPluginSuggestions({ showLoading: false });
    };
    window.addEventListener("plugin-suggestions:changed", handlePluginSuggestionsChanged);
    return () => {
      window.removeEventListener("plugin-suggestions:changed", handlePluginSuggestionsChanged);
    };
  }, [license.id]); // eslint-disable-line react-hooks/exhaustive-deps -- license-scoped listener guarded by latestLicenseIdRef

  const refreshAfterPluginSuggestionReview = async () => {
    const { data: freshLicense } = await getLicense(license.id);
    if (freshLicense) onUpdate(license.id, normalizeLicense(freshLicense));
    await refreshCustomFields();
    await loadPluginSuggestions();
  };

  const handleAcceptPluginSuggestion = async (suggestion, suggestedFieldIndexes = null) => {
    setPluginSuggestionReviewBusy(`accept:${suggestion.id}`);
    const { data, error } = await acceptPluginSuggestion(suggestion.id, suggestedFieldIndexes);
    setPluginSuggestionReviewBusy(null);
    if (error) {
      setToast(`Accept failed: ${error}`, "error");
      return;
    }
    await refreshAfterPluginSuggestionReview();
    const fields = data?.appliedFields?.join(", ");
    setToast(fields ? `Applied Official Extension suggestions: ${fields}.` : "Official Extension suggestions applied.");
  };

  const handleRejectPluginSuggestion = async (suggestion) => {
    setConfirmAction({
      title: "Reject Official Extension Suggestions",
      message: "Reject these Official Extension suggestions? No license fields will be changed.",
      confirmLabel: "Reject",
      danger: true,
      onConfirm: async () => {
        setConfirmAction(null);
        setPluginSuggestionReviewBusy(`reject:${suggestion.id}`);
        const { error } = await rejectPluginSuggestion(suggestion.id);
        setPluginSuggestionReviewBusy(null);
        if (error) {
          setToast(`Reject failed: ${error}`, "error");
          return;
        }
        await loadPluginSuggestions();
        setToast("Official Extension suggestions rejected.");
      },
    });
  };

  // Derived / computed
  const comp = license.isCompletenessExempt
    ? { percentage: null, checks: [], isComplete: false, isPending: false, isExempt: true }
    : getCompleteness({ ...license, documents: liveDocs }, globalSettings.mandatoryFields);

  const exp = getExpirationPresentation(license);

  const perms = ROLE_PERMISSIONS[user.role];
  const vis = userSettings.visibleInDetail;

  // Field edit modal
  const openFieldEdit = (config) => setFieldEdit(config);
  const closeFieldEdit = () => setFieldEdit(null);
  const openInvoiceNumbersEdit = () => setInvoiceNumbersEdit(true);
  const closeInvoiceNumbersEdit = () => setInvoiceNumbersEdit(false);
  const openSecondaryContactsEdit = () => setSecondaryContactsEdit(true);
  const closeSecondaryContactsEdit = () => setSecondaryContactsEdit(false);

  const handleFieldSaved = (updatedLicense) => {
    if (fieldEdit) {
      onUpdate(license.id, normalizeLicense(updatedLicense));
    }
    closeFieldEdit();
  };

  const handleMarkNoticeHandled = async () => {
    setNoticeActionBusy(true);
    const { data, error } = await markLicenseNoticeHandled(license.id);
    setNoticeActionBusy(false);
    if (error) {
      setToast(`Notice update failed: ${error}`, "error");
      return;
    }
    onUpdate(license.id, normalizeLicense(data));
    setToast("Notice deadline marked handled.");
  };

  // Quick link to an existing maintenance record (full edit and Edit coverage).
  // Asks first when the record already covers another license; onCancel runs
  // when the user declines.
  const confirmQuickLinkThen = (quickLinkId, proceed, onCancel) => {
    const selected = quickLinkId
      ? allLicenses.find((item) => String(item.id) === String(quickLinkId))
      : null;
    const message = selected ? coversConfirmMessage(maintenanceCandidate(selected, allLicenses)) : null;
    if (!message) return proceed();
    setConfirmAction({
      title: "Cover one more license?",
      message,
      confirmLabel: "Also cover this license",
      onConfirm: () => {
        setConfirmAction(null);
        proceed();
      },
      onCancel,
    });
    return undefined;
  };

  const linkQuickMaintenance = async (parentId, quickLinkId) => {
    const { error } = await linkMaintenanceToParent(parentId, Number(quickLinkId));
    if (!error) await queryClient.invalidateQueries({ queryKey: queryKeys.licenses });
    return error ?? null;
  };

  // Edit coverage
  const [coverageEditOpen, setCoverageEditOpen] = useState(false);
  const openCoverageEdit = () => setCoverageEditOpen(true);
  const closeCoverageEdit = () => setCoverageEditOpen(false);
  const handleCoverageSave = ({ coverage, quickLinkId }) => new Promise((resolve) => {
    confirmQuickLinkThen(quickLinkId, async () => {
      const { data, error } = await patchLicenseField(license.id, "maintenanceCoverage", coverage);
      if (error) {
        resolve({ error });
        return;
      }
      onUpdate(license.id, normalizeLicense(data));
      if (quickLinkId) {
        const linkError = await linkQuickMaintenance(license.id, quickLinkId);
        if (linkError) {
          resolve({ error: `Coverage saved, but the maintenance record could not be linked: ${linkError}` });
          return;
        }
      }
      setCoverageEditOpen(false);
      resolve({ error: null });
    }, () => resolve({ error: null }));
  });

  // Full edit
  const handleFullEditSave = () => confirmQuickLinkThen(quickLinkMaintenanceId, saveFullEdit);

  const editDirty = editingLicense
    && (quickLinkMaintenanceId !== "" || JSON.stringify(editFields) !== editBaseline);
  const editDirtyRef = useRef(editDirty);
  editDirtyRef.current = editDirty;

  const closeFullEdit = useCallback(() => {
    editDirtyRef.current = false;
    setEditingForId(null);
    setPendingLeave(null);
  }, []);

  // Leaving the edit (another license, closing the panel, another page, Back):
  // with unsaved changes, hold `proceed` and ask; returns true when asking.
  const interceptLeaveEdit = useCallback((proceed) => {
    if (!editDirtyRef.current) return false;
    setPendingLeave({ proceed });
    return true;
  }, []);

  useEffect(() => {
    if (!onRegisterLeaveGuard) return undefined;
    onRegisterLeaveGuard(interceptLeaveEdit);
    return () => onRegisterLeaveGuard(null);
  }, [onRegisterLeaveGuard, interceptLeaveEdit]);

  const cancelFullEdit = () => {
    if (!interceptLeaveEdit(null)) closeFullEdit();
  };

  const confirmDiscardEdit = () => {
    const proceed = pendingLeave?.proceed;
    closeFullEdit();
    proceed?.();
  };

  const keepEditing = () => setPendingLeave(null);

  const saveFullEdit = async () => {
    const targetId = editingForId;
    if (targetId == null || targetId !== license.id) return;
    setSavingLicense(true);
    setEditError(null);
    // parentLicenseId only travels when switching a license into Maintenance.
    const { parentLicenseId, ...fields } = editFields;
    const switchingToMaintenance = fields.licenseType === "maintenance" && license.licenseType !== "maintenance";
    const ok = await onUpdate(targetId, {
      ...fields,
      ...(switchingToMaintenance ? { parentLicenseId: Number(parentLicenseId) } : {}),
      ...typeOptInPayload(fields),
      ...metricDescriptionPayload(fields),
      invoiceNumbers: normaliseInvoiceNumbers(fields.invoiceNumbers ?? []),
      purchaseDate: fields.purchaseDate || null,
      secondaryContacts: parseSecondaryContacts(fields.secondaryContacts),
      customFieldValues: buildCustomFieldValuePayload(customFieldDefs, fields.customFieldValues, userSettings),
    });
    if (ok === false) {
      setSavingLicense(false);
      setEditError("Save failed. Review the message above and try again.");
      return;
    }
    const linkError = quickLinkMaintenanceId ? await linkQuickMaintenance(targetId, quickLinkMaintenanceId) : null;
    setSavingLicense(false);
    if (linkError) {
      setEditError(`Saved, but the maintenance record could not be linked: ${linkError}`);
      setQuickLinkMaintenanceId("");
      // The fields themselves are stored; only the link is still open.
      setEditBaseline(JSON.stringify(editFields));
      return;
    }
    await refreshCustomFields();
    closeFullEdit();
  };

  const handleStartFullEdit = () => {
    setQuickLinkMaintenanceId("");
    const fields = {
      publisherName: license.publisherName || "",
      softwareDescription: license.softwareDescription || "",
      startDate: license.startDate || "",
      endDate: license.endDate || "",
      noticeDate: license.noticeDate || "",
      purchaseDate: license.purchaseDate?.slice?.(0, 10) || "",
      contractNumber: license.contractNumber || "",
      poNumber: license.poNumber || "",
      procurementReference: license.procurementReference || "",
      // Full ordered list, so saving the form never drops additional invoices.
      invoiceNumbers: toEditableRows(license.invoiceNumbers, license.invoiceNumber),
      externalRef: license.externalRef || "",
      contactEmail: license.contactEmail || "",
      budgetOwnerEmail: license.budgetOwnerEmail || "",
      secondaryContacts: formatSecondaryContacts(license.secondaryContacts),
      supplier: license.supplier || "",
      costCentre: license.costCentre || "",
      licenseType: license.licenseType || "",
      licenseMetric: license.licenseMetric || "",
      metricDescription: license.metricDescription || "",
      portalUrl: license.portalUrl || "",
      isRenewable: license.isRenewable ?? false,
      typeDescription: license.typeDescription || "",
      quantity: license.quantity || "",
      quantityPerUnit: license.quantityPerUnit || "1",
      skuCode: license.skuCode || "",
      unitPrice: license.unitPrice || "",
      currency: license.currency || "EUR",
      maintenanceCoverage: license.maintenanceCoverage || "unknown",
      notes: license.notes || "",
      customFieldValues: customFieldValueMap(customFieldValues),
    };
    setEditFields(fields);
    setEditBaseline(JSON.stringify(fields));
    setPendingLeave(null);
    setEditingForId(license.id);
  };

  // Custom field save factory
  // Currency fields arrive canonical: FieldEditModal edits them with NumberInput.
  const makeCustomFieldSaveFn = (fieldDef) => async (normalizedValue) => {
    const item =
      fieldDef.fieldType === "currency"
        ? { customFieldDefId: fieldDef.id, valueCurrency: normalizedValue || null }
        : { customFieldDefId: fieldDef.id, valueText: normalizedValue || null };

    const { data, error } = await upsertCustomFieldValues(license.id, { values: [item] });
    if (error) return { data: null, error };

    const updated = data.values ?? [];
    setCustomFieldValues((prev) => {
      const merged = [...prev];
      updated.forEach((uv) => {
        const idx = merged.findIndex((v) => v.customFieldDefId === uv.customFieldDefId);
        if (idx >= 0) merged[idx] = uv;
        else merged.push(uv);
      });
      return merged;
    });

    return { data, error: null };
  };

  return {
    // Modal / action state
    confirmAction, setConfirmAction,
    showMaintenanceModal, setShowMaintenanceModal,

    // Field edit
    fieldEdit, openFieldEdit, closeFieldEdit, handleFieldSaved,
    coverageEditOpen, openCoverageEdit, closeCoverageEdit, handleCoverageSave,
    invoiceNumbersEdit, openInvoiceNumbersEdit, closeInvoiceNumbersEdit,
    secondaryContactsEdit, openSecondaryContactsEdit, closeSecondaryContactsEdit,

    // Toast
    toast, setToast,

    // Full edit
    editingLicense, cancelFullEdit,
    discardPending: pendingLeave !== null, confirmDiscardEdit, keepEditing,
    editFields, setEditFields,
    quickLinkMaintenanceId, setQuickLinkMaintenanceId,
    savingLicense,
    noticeActionBusy,
    editError,
    handleFullEditSave, handleStartFullEdit,
    handleMarkNoticeHandled,

    // Sections
    openSections, setOpenSections, toggleSection,

    // Maintenance history
    maintenanceHistory, setMaintenanceHistory,
    coverageHistory, setCoverageHistory,
    historyLoading,
    fetchMaintenanceHistory,

    // Documents (from useLicenseDocuments)
    documents, docsLoading, uploadingCategory, liveDocs, docCount, docAvailabilitySummary,
    documentActions, documentActionBusy,
    processingResults, processingResultHistory, processingResultsLoading, processingRequestPending, processingReviewBusy,
    handleFileUpload, handleFileRemove, handleFileDownload, handleFilePreview, handleDocumentAction,
    handleAcceptProcessingResult, handleRejectProcessingResult,
    pluginSuggestions, pluginSuggestionsLoading, pluginSuggestionReviewBusy,
    handleAcceptPluginSuggestion, handleRejectPluginSuggestion,

    // Custom fields (from useCustomFields)
    customFieldValues,
    customFieldDefs,
    customFieldsLoading,
    cfBySection: customFieldsBySection,
    makeCustomFieldSaveFn,

    // Computed / derived
    comp, exp, perms, vis,
  };
}
