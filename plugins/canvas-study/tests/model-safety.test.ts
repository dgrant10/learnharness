import assert from "node:assert/strict";
import { test } from "node:test";
import { modelSafeAuth, modelSafeCourse } from "../src/backend.ts";

test("modelSafeAuth keeps a short status and drops raw error text and login ids", () => {
  const expired = modelSafeAuth({
    authenticated: false,
    authMode: "cookie",
    baseUrl: "https://canvas.test",
    userName: "Ada",
    loginId: "ada@example.edu",
    configFile: "/home/x/.config/csu-canvas/config.json",
    error: "Canvas returned HTML login page: <html>canvas_session=secret</html>",
  });
  assert.deepEqual(expired, {
    authenticated: false,
    authMode: "cookie",
    baseUrl: "https://canvas.test",
    status: "needs-sign-in",
    userName: "Ada",
  });
  const serialized = JSON.stringify(expired);
  assert.ok(!serialized.includes("secret"));
  assert.ok(!serialized.includes("ada@example.edu"));
  assert.ok(!serialized.includes("config.json"));

  assert.equal(
    modelSafeAuth({ authenticated: false, authMode: "none", baseUrl: "https://canvas.test", configFile: "x" }).status,
    "not-configured",
  );
  assert.equal(
    modelSafeAuth({ authenticated: true, authMode: "token", baseUrl: "https://canvas.test", configFile: "x" }).status,
    "ok",
  );
});

test("modelSafeCourse removes scores and grades", () => {
  const safe = modelSafeCourse({
    id: 1,
    courseCode: "CS 314",
    name: "Software Engineering",
    term: "Fall 2026",
    currentScore: 91.5,
    currentGrade: "A-",
    archivedDir: null,
    lastSyncedAt: null,
  });
  assert.equal("currentScore" in safe, false);
  assert.equal("currentGrade" in safe, false);
  assert.equal(safe.courseCode, "CS 314");
});
