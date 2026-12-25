import * as FileSystem from "expo-file-system";

const PRIVATE_ATTACH_DIR = `${FileSystem.documentDirectory ?? ""}nodus_private_attachments/`;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MiB

const ALLOWED_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "pdf",
  "txt",
  "md",
  "csv",
  "mp4",
  "m4a",
  "mp3",
  "ogg",
  "opus",
  "wav",
  "docx",
  "xlsx",
  "zip",
]);

/**
 * Strips path separators, traversal tokens, and control characters so
 * downloaded attachments can NEVER escape the private app sandbox directory.
 */
export function sanitizeAttachmentFilename(raw: string): string {
  const base = raw
    .replace(/\\/g, "/")
    .split("/")
    .pop() ?? "file";
  const cleaned = base
    .replace(/\.\.+/g, ".")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 96);
  return cleaned || `attachment_${Date.now()}`;
}

export function validateAttachmentMeta(filename: string, sizeBytes: number): {
  ok: boolean;
  reason?: string;
} {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, reason: "Invalid attachment file size." };
  }
  if (sizeBytes > MAX_ATTACHMENT_BYTES) {
    return { ok: false, reason: "Attachment exceeds 25 MB mobile cache limit." };
  }
  const safe = sanitizeAttachmentFilename(filename);
  const ext = safe.includes(".") ? safe.split(".").pop()?.toLowerCase() ?? "" : "";
  if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, reason: `Unsupported or unsafe attachment extension ".${ext || "unknown"}".` };
  }
  return { ok: true };
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "nodus:";
  } catch {
    return false;
  }
}

export function getPrivateAttachmentPath(userId: string, filename: string): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeName = sanitizeAttachmentFilename(filename);
  return `${PRIVATE_ATTACH_DIR}${safeUser}/${safeName}`;
}

export async function pruneExpiredTempAttachments(
  userId: string,
  maxAgeMs = 14 * 24 * 3600_000
): Promise<number> {
  if (!FileSystem.documentDirectory) return 0;
  const dir = `${PRIVATE_ATTACH_DIR}${userId.replace(/[^a-zA-Z0-9_-]/g, "_")}/`;
  let removed = 0;
  try {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) return 0;
    const files = await FileSystem.readDirectoryAsync(dir);
    const nowSec = Date.now() / 1000;
    const maxAgeSec = maxAgeMs / 1000;
    for (const f of files) {
      const path = `${dir}${f}`;
      const fInfo = await FileSystem.getInfoAsync(path);
      if (fInfo.exists && !fInfo.isDirectory && fInfo.modificationTime) {
        if (nowSec - fInfo.modificationTime > maxAgeSec) {
          await FileSystem.deleteAsync(path, { idempotent: true });
          removed += 1;
        }
      }
    }
  } catch {
    // Non-fatal
  }
  return removed;
}

export async function wipeUserAttachments(userId: string): Promise<void> {
  if (!FileSystem.documentDirectory) return;
  const dir = `${PRIVATE_ATTACH_DIR}${userId.replace(/[^a-zA-Z0-9_-]/g, "_")}/`;
  await FileSystem.deleteAsync(dir, { idempotent: true }).catch(() => {});
}
