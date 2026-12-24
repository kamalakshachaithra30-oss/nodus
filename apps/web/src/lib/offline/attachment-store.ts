import { generateUuidV7 } from "@nodus/protocol";
import type { LocalAttachment, NodusOfflineDb } from "./db";

export const MAX_ATTACHMENT_DRAFT_BYTES = 25 * 1024 * 1024; // 25 MB validation ceiling
const MAX_INLINE_BLOB_BYTES = 5 * 1024 * 1024; // Avoid caching huge files in IndexedDB RAM

export const ALLOWED_DRAFT_MIME_PREFIXES = [
  "image/",
  "video/",
  "audio/",
  "application/pdf",
  "text/plain",
];

export function validateAttachmentDraft(file: File): { ok: boolean; error?: string } {
  if (file.size === 0) {
    return { ok: false, error: "Cannot attach an empty file." };
  }
  if (file.size > MAX_ATTACHMENT_DRAFT_BYTES) {
    return { ok: false, error: "File exceeds the 25 MB preparation limit." };
  }
  const allowed = ALLOWED_DRAFT_MIME_PREFIXES.some((prefix) =>
    file.type.startsWith(prefix)
  );
  if (!allowed && file.type !== "") {
    return { ok: false, error: `Unsupported file type: ${file.type}` };
  }
  return { ok: true };
}

/**
 * Saves offline-aware attachment metadata locally with status `pending_upload`.
 * Never marks an attachment as uploaded — actual R2/Supabase upload lands in Phase 8.
 */
export async function saveAttachmentDraft(
  db: NodusOfflineDb,
  ownerUserId: string,
  conversationId: string,
  messageClientId: string,
  file: File
): Promise<LocalAttachment> {
  const check = validateAttachmentDraft(file);
  if (!check.ok) {
    throw new Error(check.error ?? "Invalid attachment.");
  }

  const record: LocalAttachment = {
    ownerUserId,
    id: generateUuidV7(),
    conversationId,
    messageClientId,
    fileName: file.name.slice(0, 180),
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
    uploadStatus: "pending_upload",
    createdAt: new Date().toISOString(),
    ...(file.size <= MAX_INLINE_BLOB_BYTES ? { localBlob: file } : {}),
  };

  await db.attachments.put(record);
  return record;
}
