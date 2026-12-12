import { beforeEach, describe, expect, it } from "vitest";
import { demoRequest } from "../router.js";
import { ARCHIVE_MODE_DETAIL, resetStore, store } from "../store.js";

async function login() {
  await demoRequest("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "demo", password: "demo" }),
  });
}

function put(path, body) {
  return demoRequest(path, { method: "PUT", body: JSON.stringify(body) });
}

function clearOpenWork() {
  store.sourcingItems.forEach((item) => { item.status = "cancelled"; });
  store.sourcingRequests.forEach((request) => { request.status = "cancelled"; });
  store.pendingOrders.forEach((order) => { order.status = "cancelled"; });
  store.licenses.forEach((license) => {
    if (license.lifecycleStatus === "pending_renewal") license.lifecycleStatus = null;
  });
}

describe("demo archive mode", () => {
  beforeEach(async () => {
    resetStore();
    await login();
  });

  it("refuses the switch while work is open and lists it", async () => {
    store.pendingOrders.push({ id: 9001, status: "pending", items: [] });

    const { error } = await put("/api/settings/global", { archive_mode: true });

    expect(error).toMatch(/^Finish or cancel open work before turning on archive mode \(/);
    expect(error).toMatch(/pending orders: \d+/);
    expect(store.globalSettings.archive_mode).toBe(false);
  });

  it("turns on, publishes the setting, stops alerts and refuses procurement writes", async () => {
    clearOpenWork();
    const before = await demoRequest("/api/notifications", { method: "GET" });
    expect(before.data.length).toBeGreaterThan(0);

    const { error } = await put("/api/settings/global", { archive_mode: true });
    expect(error).toBeNull();

    const publicSettings = await demoRequest("/api/settings/global/public", { method: "GET" });
    expect(publicSettings.data.archive_mode).toBe(true);
    expect((await demoRequest("/api/notifications", { method: "GET" })).data).toEqual([]);
    const order = await demoRequest("/api/pending-orders", { method: "POST", body: JSON.stringify({ po_number: "PO-X" }) });
    expect(order.error).toBe(ARCHIVE_MODE_DETAIL);
    const renewal = await demoRequest(`/api/licenses/${store.licenses[0].id}/initiate-renewal`, { method: "POST", body: "{}" });
    expect(renewal.error).toBe(ARCHIVE_MODE_DETAIL);
    expect((await demoRequest("/api/pending-orders", { method: "GET" })).error).toBeNull();
  });

  it("has no Expiring licenses in archive mode and brings them back when off", async () => {
    clearOpenWork();
    const expiringIds = store.licenses.filter((license) => license.expirationStatus === "expiring").map((l) => l.id);
    expect(expiringIds.length).toBeGreaterThan(0);

    await put("/api/settings/global", { archive_mode: true });
    expect(store.licenses.filter((license) => license.expirationStatus === "expiring")).toEqual([]);
    for (const id of expiringIds) {
      expect(store.licenses.find((license) => license.id === id).expirationStatus).toBe("active");
    }

    await put("/api/settings/global", { archive_mode: false });
    expect(store.licenses.filter((license) => license.expirationStatus === "expiring").map((l) => l.id)).toEqual(expiringIds);
  });
});
