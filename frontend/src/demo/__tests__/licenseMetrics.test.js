import { beforeEach, describe, expect, it } from "vitest";
import { demoRequest } from "../router.js";
import { resetStore } from "../store.js";

async function login() {
  await demoRequest("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "demo", password: "demo" }),
  });
}

function send(method, path, body) {
  return demoRequest(path, { method, body: JSON.stringify(body) });
}

const otherLicense = {
  publisherName: "Acme", softwareDescription: "Mailbox suite", licenseType: "subscription",
  licenseMetric: "other", metricDescription: " Per named mailbox ", currency: "EUR",
};

describe("demo license metrics", () => {
  beforeEach(async () => {
    resetStore();
    await login();
  });

  it("keeps the description on Other and clears it on a full edit to Per User", async () => {
    const { data: created } = await send("POST", "/api/licenses", otherLicense);
    expect(created.metricDescription).toBe("Per named mailbox");

    const { data: edited } = await send("PUT", `/api/licenses/${created.id}`, { licenseMetric: "per_user" });
    expect(edited.metricDescription).toBeNull();
  });

  it("clears the description on a single-field edit to another metric", async () => {
    const { data: created } = await send("POST", "/api/licenses", otherLicense);

    const { data: patched } = await send("PATCH", `/api/licenses/${created.id}/field`, { field: "licenseMetric", value: "user_cal" });

    expect(patched.licenseMetric).toBe("user_cal");
    expect(patched.metricDescription).toBeNull();
  });
});
