import { describe, expect, it, vi } from "vitest";

vi.mock("expo-file-system", () => ({
  documentDirectory: "file:///sandbox/",
  getInfoAsync: async () => ({ exists: false }),
  readDirectoryAsync: async () => [],
  deleteAsync: async () => undefined,
}));

import {
  isSafeExternalUrl,
  sanitizeAttachmentFilename,
  validateAttachmentMeta,
} from "./attachment-security";

describe("attachment-security", () => {
  it("strips path traversal and unsafe characters from filenames", () => {
    expect(sanitizeAttachmentFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeAttachmentFilename("..\\secret\\my file?.png")).toBe("my_file_.png");
  });

  it("validates extension allowlist and max file size", () => {
    expect(validateAttachmentMeta("photo.jpg", 1024).ok).toBe(true);
    expect(validateAttachmentMeta("malware.apk", 1024).ok).toBe(false);
    expect(validateAttachmentMeta("script.exe", 1024).ok).toBe(false);
    expect(validateAttachmentMeta("huge.mp4", 40 * 1024 * 1024).ok).toBe(false);
  });

  it("allows only safe external URL schemes", () => {
    expect(isSafeExternalUrl("https://nodus-sandy.vercel.app")).toBe(true);
    expect(isSafeExternalUrl("nodus://chat/123")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
  });
});
