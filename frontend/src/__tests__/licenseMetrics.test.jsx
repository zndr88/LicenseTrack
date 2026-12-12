import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import MetricDescriptionField from "../components/licenses/MetricDescriptionField.jsx";
import { LICENSE_METRICS } from "../constants/licenseData.js";
import { licenseMetricLabel, metricDescriptionPayload } from "../utils/licenseTypeRules.js";

describe("license metrics", () => {
  it("lists the new metrics with their labels", () => {
    const labels = Object.fromEntries(LICENSE_METRICS.map(({ value, label }) => [value, label]));
    expect(labels).toMatchObject({
      user_cal: "User CAL",
      device_cal: "Device CAL",
      per_server: "Per Server",
      install: "Per Installation",
      points: "Points / Credits",
    });
  });

  it("shows Other with its description, and plain labels otherwise", () => {
    expect(licenseMetricLabel(LICENSE_METRICS, "other", "Per mailbox")).toBe("Other / Unknown: Per mailbox");
    expect(licenseMetricLabel(LICENSE_METRICS, "other", null)).toBe("Other / Unknown");
    expect(licenseMetricLabel(LICENSE_METRICS, "user_cal", "ignored")).toBe("User CAL");
    expect(licenseMetricLabel(LICENSE_METRICS, "", null)).toBeNull();
  });

  it("sends the description only with Other", () => {
    expect(metricDescriptionPayload({ licenseMetric: "other", metricDescription: " Per mailbox " })).toEqual({ metricDescription: "Per mailbox" });
    expect(metricDescriptionPayload({ licenseMetric: "other", metricDescription: "  " })).toEqual({ metricDescription: null });
    expect(metricDescriptionPayload({ licenseMetric: "per_user", metricDescription: "Per mailbox" })).toEqual({ metricDescription: null });
  });

  it("shows the description field only for Other", () => {
    const onChange = vi.fn();
    const { rerender } = render(<MetricDescriptionField idPrefix="t" licenseMetric="per_user" value="" onChange={onChange} />);
    expect(screen.queryByLabelText("Metric Description")).toBeNull();

    rerender(<MetricDescriptionField idPrefix="t" licenseMetric="other" value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Metric Description"), { target: { value: "Per mailbox" } });
    expect(onChange).toHaveBeenCalledWith("Per mailbox");
  });
});
