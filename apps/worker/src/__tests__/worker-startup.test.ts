import { describe, it, expect, vi, beforeEach } from "vitest";

const connectMongoMock = vi.fn();
const ensureRedisReadyMock = vi.fn();
const loggerInfoMock = vi.fn();
const loggerErrorMock = vi.fn();
const workerOnMock = vi.fn();

vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation((name: string) => ({
    name,
    on: workerOnMock,
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("../infrastructure/mongodb/mongo-connection.js", () => ({
  connectMongo: connectMongoMock,
  disconnectMongo: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../queues/connection.js", () => ({
  redisConnection: { quit: vi.fn().mockResolvedValue("OK") },
  ensureRedisReady: ensureRedisReadyMock,
}));

vi.mock("../queues/queue-manager.js", () => ({
  closeAllQueues: vi.fn().mockResolvedValue(undefined),
  getQueue: vi.fn(() => ({
    upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("../infrastructure/socket/redis-emitter.js", () => ({
  closeRedisEmitter: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@veyora/utils", async () => {
  const actual = await vi.importActual<typeof import("@veyora/utils")>("@veyora/utils");
  return {
    ...actual,
    logger: {
      info: loggerInfoMock,
      warn: vi.fn(),
      error: loggerErrorMock,
      debug: vi.fn(),
    },
  };
});

describe("Worker Startup Lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("emits WORKER_READY only after MongoDB, Redis, and all 6 workers succeed", async () => {
    const order: string[] = [];
    connectMongoMock.mockImplementation(async () => {
      order.push("mongo");
    });
    ensureRedisReadyMock.mockImplementation(async () => {
      order.push("redis");
    });
    loggerInfoMock.mockImplementation((tagOrObj: unknown) => {
      if (tagOrObj === "WORKER_READY") order.push("ready");
    });

    const { startWorker } = await import("../index.js");
    const workers = await startWorker();

    expect(workers).toHaveLength(6);
    expect(order).toEqual(["mongo", "redis", "ready"]);
  }, 15000);

  it("does not emit WORKER_READY if MongoDB connection fails", async () => {
    connectMongoMock.mockRejectedValueOnce(new Error("Mongo unreachable"));

    const { startWorker } = await import("../index.js");
    await expect(startWorker()).rejects.toThrow("Mongo unreachable");

    expect(ensureRedisReadyMock).not.toHaveBeenCalled();
    expect(loggerInfoMock).not.toHaveBeenCalledWith("WORKER_READY", expect.anything());
  }, 15000);

  it("does not emit WORKER_READY if Redis readiness fails", async () => {
    connectMongoMock.mockResolvedValueOnce(undefined);
    ensureRedisReadyMock.mockRejectedValueOnce(new Error("Redis timeout"));

    const { startWorker } = await import("../index.js");
    await expect(startWorker()).rejects.toThrow("Redis timeout");

    expect(loggerInfoMock).not.toHaveBeenCalledWith("WORKER_READY", expect.anything());
  }, 15000);
});
