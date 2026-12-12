import { useCallback, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { getContracts } from "../../../api/contracts.js";
import { getLicenses } from "../../../api/licenses.js";
import { getSourcingItems } from "../../../api/sourcing.js";
import { queryKeys } from "../../../queryKeys.js";
import { fetchLicenseStats, fetchPendingOrders } from "../../../queryFns.js";
import { fetchCustomFieldDefinitions } from "../../../hooks/useCustomFieldDefinitions.js";
import { normalizeLicense } from "../../../utils/helpers.js";
import {
  getCustomFieldValuesMapFromQueryData,
  getLicensesFromQueryData,
} from "../../../utils/licenseQueryData.js";
import { useProcurementDataEnabled } from "../../../hooks/useArchiveMode.js";

const EMPTY_ARRAY = [];

export async function fetchLicensesData() {
  const { data, error } = await getLicenses({ includeRetired: true });
  if (error) throw new Error(error);
  const normalized = (data ?? []).map(normalizeLicense);
  const valMap = new Map();
  for (const license of normalized) {
    const values = license.customFields ?? [];
    if (values.length > 0) valMap.set(license.id, values);
  }
  return { licenses: normalized, customFieldValuesMap: valMap };
}

async function fetchSourcingItems() {
  const { data, error } = await getSourcingItems();
  if (error) throw new Error(error);
  return data ?? EMPTY_ARRAY;
}

async function fetchContracts() {
  const { data, error } = await getContracts();
  if (error) throw new Error(error);
  return data ?? EMPTY_ARRAY;
}

export function useLicensesPageData({ showError, includeContracts = false }) {
  // Archive mode hides Sourcing and Pending Orders: their lists are not requested.
  const procurementDataEnabled = useProcurementDataEnabled();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: queryKeys.licenses,
    queryFn: fetchLicensesData,
  });

  useEffect(() => {
    if (error) showError(error.message);
  }, [error, showError]);

  const licenses = getLicensesFromQueryData(data);
  const customFieldValuesMap = getCustomFieldValuesMapFromQueryData(data);

  const statsQuery = useQuery({
    queryKey: queryKeys.licenseStats,
    queryFn: fetchLicenseStats,
  });

  const sourcingQuery = useQuery({
    queryKey: queryKeys.sourcingItems,
    queryFn: fetchSourcingItems,
    enabled: procurementDataEnabled,
  });

  const pendingOrdersQuery = useQuery({
    queryKey: queryKeys.pendingOrders,
    queryFn: fetchPendingOrders,
    enabled: procurementDataEnabled,
  });

  const contractsQuery = useQuery({
    queryKey: queryKeys.contracts,
    queryFn: fetchContracts,
    enabled: includeContracts,
  });

  const customFieldDefsQuery = useQuery({
    queryKey: queryKeys.customFieldDefs,
    queryFn: fetchCustomFieldDefinitions,
  });

  const auxiliaryIssues = useMemo(() => [
    { key: "stats", label: "portfolio statistics", query: statsQuery },
    { key: "sourcing", label: "sourcing totals", query: sourcingQuery },
    { key: "pendingOrders", label: "pending-order totals", query: pendingOrdersQuery },
    ...(includeContracts ? [{ key: "contracts", label: "contracts", query: contractsQuery }] : []),
    { key: "customFields", label: "custom-field definitions", query: customFieldDefsQuery },
  ].filter(({ query }) => query.error).map(({ key, label, query }) => ({
    key,
    label,
    message: query.error.message,
    hasRetainedData: query.data !== undefined,
    retry: query.refetch,
  })), [
    contractsQuery,
    customFieldDefsQuery,
    includeContracts,
    pendingOrdersQuery,
    sourcingQuery,
    statsQuery,
  ]);

  const retryAuxiliaryData = useCallback(
    () => Promise.all(auxiliaryIssues.map((issue) => issue.retry())),
    [auxiliaryIssues],
  );

  return {
    licenses,
    licensesLoading: isLoading,
    licensesError: error?.message ?? null,
    loadLicenses: refetch,
    apiStats: statsQuery.data ?? null,
    sourcingItems: sourcingQuery.data ?? EMPTY_ARRAY,
    pendingOrders: pendingOrdersQuery.data ?? EMPTY_ARRAY,
    contracts: contractsQuery.data ?? EMPTY_ARRAY,
    customFieldDefs: customFieldDefsQuery.data ?? EMPTY_ARRAY,
    customFieldValuesMap,
    auxiliaryIssues,
    retryAuxiliaryData,
    sourcingTotalsUnavailable: Boolean(sourcingQuery.error && sourcingQuery.data === undefined),
    pendingOrderTotalsUnavailable: Boolean(pendingOrdersQuery.error && pendingOrdersQuery.data === undefined),
  };
}
