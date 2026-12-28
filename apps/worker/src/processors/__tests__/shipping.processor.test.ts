import { describe, it, expect, vi } from "vitest";
import type { Job } from "bullmq";
import type { ShippingJobPayload } from "@veyora/types";
import { processShippingJob } from "../shipping.processor";
import { workerSocketEmitter } from "../../infrastructure/socket/redis-emitter";

describe("processShippingJob", () => {
  it("processes shipping:sync-tracking jobs cleanly", async () => {
    const res = await processShippingJob({
      id: "job_1",
      data: { type: "shipping:sync-tracking" },
    } as unknown as Job<ShippingJobPayload>);

    expect(res).toEqual({
      success: true,
      type: "shipping:sync-tracking",
      processed: true,
    });
  });

  it("emits socket update for shipping:webhook-process jobs", async () => {
    const emitSpy = vi.spyOn(workerSocketEmitter, "emitOrderUpdate").mockImplementation(() => {});

    const res = await processShippingJob({
      id: "job_2",
      data: {
        type: "shipping:webhook-process",
        shipmentId: "ship_123",
        awb: "SR999999",
      },
    } as unknown as Job<ShippingJobPayload>);

    expect(emitSpy).toHaveBeenCalledWith({
      orderId: "ship_123",
      orderNumber: "SR999999",
      status: "tracking_updated",
    });
    expect(res.processed).toBe(true);
  });
});
