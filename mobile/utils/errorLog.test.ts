/// <reference types="jest" />
// Error log: identical errors merge into one entry with a count, different ones
// each get theirs, and saved reports stay until a send gets through. Run: npm test
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
const mockPost = jest.fn();
jest.mock("../services/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return { ApiError, api: { post: (...args: unknown[]) => mockPost(...args) } };
});

import { ApiError } from "../services/api";
import { reportError, sendErrorReports } from "./errorLog";

test("a looping error is one entry with its first and last time; reports stay until sent", async () => {
  jest.useFakeTimers({ now: new Date("2026-12-20T10:00:00Z"), doNotFake: ["setImmediate", "nextTick"] });
  for (let i = 0; i < 30; i++) {
    void reportError("sync create transaction", new TypeError("Failed to fetch"), true);
    jest.setSystemTime(new Date(Date.now() + 60_000)); // one a minute
  }
  await reportError("sync create transaction", new ApiError(422, "Invalid amount"), true);
  jest.useRealTimers();

  mockPost.mockRejectedValueOnce(new TypeError("Failed to fetch")); // still offline
  await sendErrorReports();
  mockPost.mockResolvedValueOnce(undefined);
  await sendErrorReports();

  expect(mockPost).toHaveBeenLastCalledWith("/client-errors", {
    errors: [
      expect.objectContaining({
        context: "sync create transaction", message: "Failed to fetch", status: "no answer", online: true, count: 30,
        first_at: "2026-12-20T10:00:00.000Z", last_at: "2026-12-20T10:29:00.000Z",
      }),
      // Same context, but the server answered: a different error.
      expect.objectContaining({ message: "Invalid amount", status: "422", count: 1 }),
    ],
  });

  await sendErrorReports(); // sent and cleared: nothing left to send
  expect(mockPost).toHaveBeenCalledTimes(2);
});
