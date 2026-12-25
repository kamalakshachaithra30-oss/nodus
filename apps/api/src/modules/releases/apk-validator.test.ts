import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeCertFingerprint, validateApkFile } from "./apk-validator.js";

describe("apk-validator", () => {
  it("normalizes SHA-256 certificate fingerprints cleanly", () => {
    const raw = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";
    expect(normalizeCertFingerprint(raw)).toBe(
      "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99"
    );
    expect(normalizeCertFingerprint("invalid")).toBeNull();
  });

  it("rejects arbitrary non-APK files renamed with .apk extension", async () => {
    const tmp = path.join(os.tmpdir(), `nodus-fake-${Date.now()}.apk`);
    fs.writeFileSync(tmp, "this is not an android apk file at all");
    try {
      const report = await validateApkFile({
        filePath: tmp,
        expectedPackageId: "app.nodus.mobile",
        maxSizeBytes: 250 * 1024 * 1024,
      });
      expect(report.valid).toBe(false);
      expect(report.errors.some((e) => /not a valid Android APK/i.test(e))).toBe(true);
      expect(report.sha256Hex).toHaveLength(64);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  it("rejects SHA-256 checksum mismatches", async () => {
    const tmp = path.join(os.tmpdir(), `nodus-chk-${Date.now()}.apk`);
    fs.writeFileSync(tmp, "placeholder-bytes");
    try {
      const report = await validateApkFile({
        filePath: tmp,
        expectedPackageId: "app.nodus.mobile",
        expectedSha256: "0".repeat(64),
        maxSizeBytes: 250 * 1024 * 1024,
      });
      expect(report.valid).toBe(false);
      expect(report.errors.some((e) => /checksum/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
});
