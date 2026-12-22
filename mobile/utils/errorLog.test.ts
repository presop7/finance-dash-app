/// <reference types="jest" />
// Error log: identical errors merge into one entry with a count, different ones
// each get theirs, and saved reports stay until a send gets through. Run: npm test
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
const mockPost = jest.fn();
jest.mock("../services/api", () => ({ api: { post: (...args: unknown[]) => mockPost(...args) } }));

import { reportError, sendErrorReports } from "./errorLog";

test("a looping error is one entry; reports stay until sent", async () => {
  for (let i = 0; i < 30; i++) void reportError("sync create transaction", new TypeError("Failed to fetch"));
  await reportError("load data", new Error("Not signed in"));

  mockPost.mockRejectedValueOnce(new TypeError("Failed to fetch")); // still offline
  await sendErrorReports();
  mockPost.mockResolvedValueOnce(undefined);
  await sendErrorReports();

  expect(mockPost).toHaveBeenLastCalledWith("/client-errors", {
    errors: [
      expect.objectContaining({ context: "sync create transaction", message: "Failed to fetch", count: 30 }),
      expect.objectContaining({ context: "load data", message: "Not signed in", count: 1 }),
    ],
  });

  await sendErrorReports(); // sent and cleared: nothing left to send
  expect(mockPost).toHaveBeenCalledTimes(2);
});
