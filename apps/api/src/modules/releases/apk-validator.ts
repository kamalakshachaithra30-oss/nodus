import { X509Certificate, createHash } from "node:crypto";
import fs from "node:fs";
import zlib from "node:zlib";
import type { ApkValidationCheck, ApkValidationReport } from "@nodus/shared-types";

// =============================================================================
// Binary Android APK Validator (Zero native deps, bounded memory via fd reads)
//
// Validates:
//   1. Real ZIP signature & Central Directory structure (rejects renamed files)
//   2. Required APK entries: AndroidManifest.xml, classes*.dex, resources.arsc
//   3. Binary AXML parsing of AndroidManifest.xml (package, versionCode, versionName)
//   4. Signing block v2/v3 ("APK Sig Block 42") & v1 JAR signing certificate
//      extraction via Node `crypto.X509Certificate`
//   5. SHA-256 checksum & trusted release certificate comparison
//
// Note: Full cryptographic APK v2/v3 chunk-by-chunk digest verification requires
// Android's `apksigner verify` during CI/build (JDK is not installed on Render Free).
// =============================================================================

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const APK_SIG_BLOCK_MAGIC = "APK Sig Block 42";
const APK_V2_BLOCK_ID = 0x7109871a;
const APK_V3_BLOCK_ID = 0xf05368c0;

export function normalizeCertFingerprint(hex: string | null | undefined): string | null {
  if (!hex) return null;
  const clean = hex.replace(/[^a-fA-F0-9]/g, "").toUpperCase();
  if (clean.length !== 64) return null;
  return clean.match(/.{2}/g)!.join(":");
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function readRange(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.allocUnsafe(length);
  const read = fs.readSync(fd, buf, 0, length, offset);
  return read === length ? buf : buf.subarray(0, read);
}

function parseZipCentralDirectory(
  fd: number,
  fileSize: number
): { entries: ZipEntry[]; centralDirOffset: number } | null {
  if (fileSize < 22) return null;
  const head = readRange(fd, 0, 4);
  if (head.length < 4 || head.readUInt32LE(0) !== LFH_SIG) {
    return null;
  }

  const tailLen = Math.min(fileSize, 65535 + 22);
  const tailOffset = fileSize - tailLen;
  const tail = readRange(fd, tailOffset, tailLen);

  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return null;

  const entryCount = tail.readUInt16LE(eocdPos + 10);
  const cdSize = tail.readUInt32LE(eocdPos + 12);
  const cdOffset = tail.readUInt32LE(eocdPos + 16);

  if (cdOffset + cdSize > fileSize || cdSize > 64 * 1024 * 1024) {
    return null;
  }

  const cd = readRange(fd, cdOffset, cdSize);
  const entries: ZipEntry[] = [];
  let pos = 0;

  for (let i = 0; i < entryCount && pos + 46 <= cd.length; i++) {
    if (cd.readUInt32LE(pos) !== CD_SIG) break;
    const compressionMethod = cd.readUInt16LE(pos + 10);
    const compressedSize = cd.readUInt32LE(pos + 20);
    const uncompressedSize = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const localHeaderOffset = cd.readUInt32LE(pos + 42);

    if (pos + 46 + nameLen > cd.length) break;
    const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    entries.push({ name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return { entries, centralDirOffset: cdOffset };
}

function readZipEntryData(fd: number, entry: ZipEntry, maxOutputBytes = 4 * 1024 * 1024): Buffer | null {
  if (entry.uncompressedSize > maxOutputBytes || entry.compressedSize > maxOutputBytes) {
    return null;
  }
  const lfh = readRange(fd, entry.localHeaderOffset, 30);
  if (lfh.length < 30 || lfh.readUInt32LE(0) !== LFH_SIG) return null;
  const nameLen = lfh.readUInt16LE(26);
  const extraLen = lfh.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const compressed = readRange(fd, dataOffset, entry.compressedSize);
  if (entry.compressionMethod === 0) return compressed;
  if (entry.compressionMethod === 8) {
    return zlib.inflateRawSync(compressed, { maxOutputLength: maxOutputBytes });
  }
  return null;
}

/**
 * Minimal parser for Android Binary XML (`AXML`) string pool + root `<manifest>` attributes.
 */
function parseBinaryAndroidManifest(buf: Buffer): {
  packageId: string | null;
  versionName: string | null;
  versionCode: number | null;
} {
  if (buf.length < 8 || buf.readUInt16LE(0) !== 0x0003) {
    return { packageId: null, versionName: null, versionCode: null };
  }

  let offset = buf.readUInt16LE(2);
  let strings: string[] = [];
  let packageId: string | null = null;
  let versionName: string | null = null;
  let versionCode: number | null = null;

  while (offset + 8 <= buf.length) {
    const chunkType = buf.readUInt16LE(offset);
    const headerSize = buf.readUInt16LE(offset + 2);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkSize < 8 || offset + chunkSize > buf.length) break;

    if (chunkType === 0x0001 && headerSize >= 28) {
      // RES_STRING_POOL_TYPE
      const stringCount = buf.readUInt32LE(offset + 8);
      const flags = buf.readUInt32LE(offset + 16);
      const stringsStart = buf.readUInt32LE(offset + 20);
      const isUtf8 = (flags & (1 << 8)) !== 0;
      const offsetsStart = offset + headerSize;
      const dataStart = offset + stringsStart;
      strings = [];

      for (let i = 0; i < stringCount; i++) {
        const strOffPos = offsetsStart + i * 4;
        if (strOffPos + 4 > offset + chunkSize) break;
        const rel = buf.readUInt32LE(strOffPos);
        let p = dataStart + rel;
        if (p >= offset + chunkSize) {
          strings.push("");
          continue;
        }
        if (isUtf8) {
          // UTF-8 length encoded as 1 or 2 bytes (char len, then byte len)
          const c1 = buf[p++]!;
          if ((c1 & 0x80) !== 0) p++;
          if (p >= offset + chunkSize) {
            strings.push("");
            continue;
          }
          let byteLen = buf[p++]!;
          if ((byteLen & 0x80) !== 0) {
            if (p >= offset + chunkSize) {
              strings.push("");
              continue;
            }
            byteLen = ((byteLen & 0x7f) << 8) | buf[p++]!;
          }
          const end = Math.min(p + byteLen, offset + chunkSize);
          strings.push(buf.subarray(p, end).toString("utf8"));
        } else {
          if (p + 2 > offset + chunkSize) {
            strings.push("");
            continue;
          }
          let charLen = buf.readUInt16LE(p);
          p += 2;
          if ((charLen & 0x8000) !== 0) {
            if (p + 2 > offset + chunkSize) {
              strings.push("");
              continue;
            }
            charLen = ((charLen & 0x7fff) << 16) | buf.readUInt16LE(p);
            p += 2;
          }
          const end = Math.min(p + charLen * 2, offset + chunkSize);
          strings.push(buf.subarray(p, end).toString("utf16le"));
        }
      }
    } else if (chunkType === 0x0102 && offset + 36 <= buf.length) {
      // RES_XML_START_ELEMENT_TYPE
      const nameIdx = buf.readInt32LE(offset + 20);
      const tagName = strings[nameIdx];
      if (tagName === "manifest") {
        const attrStart = buf.readUInt16LE(offset + 24);
        const attrSize = buf.readUInt16LE(offset + 26);
        const attrCount = buf.readUInt16LE(offset + 28);
        const attrsBase = offset + 16 + attrStart;

        for (let a = 0; a < attrCount; a++) {
          const ap = attrsBase + a * attrSize;
          if (ap + 20 > offset + chunkSize) break;
          const attrNameIdx = buf.readInt32LE(ap + 4);
          const rawValueIdx = buf.readInt32LE(ap + 8);
          const dataType = buf[ap + 15]!;
          const typedData = buf.readUInt32LE(ap + 16);
          const attrName = strings[attrNameIdx];

          if (attrName === "package") {
            packageId =
              rawValueIdx >= 0
                ? (strings[rawValueIdx] ?? null)
                : dataType === 0x03
                  ? (strings[typedData] ?? null)
                  : null;
          } else if (attrName === "versionName") {
            versionName =
              rawValueIdx >= 0
                ? (strings[rawValueIdx] ?? null)
                : dataType === 0x03
                  ? (strings[typedData] ?? null)
                  : null;
          } else if (attrName === "versionCode") {
            if (dataType === 0x10 || dataType === 0x11) {
              versionCode = typedData;
            }
          }
        }
        break;
      }
    }

    offset += chunkSize;
  }

  return { packageId, versionName, versionCode };
}

/**
 * Extracts first X.509 certificate from an APK Signature Scheme v2/v3 signing block.
 */
function extractV2V3SigningCertificate(
  fd: number,
  centralDirOffset: number
): { cert: X509Certificate; scheme: "v2_v3" } | null {
  if (centralDirOffset < 32) return null;
  const footer = readRange(fd, centralDirOffset - 24, 24);
  if (footer.length < 24) return null;
  const magic = footer.subarray(8, 24).toString("ascii");
  if (magic !== APK_SIG_BLOCK_MAGIC) return null;

  const blockSize = Number(footer.readBigUInt64LE(0));
  const blockStart = centralDirOffset - 8 - blockSize;
  if (blockSize < 24 || blockStart < 0 || blockSize > 16 * 1024 * 1024) return null;

  const block = readRange(fd, blockStart, blockSize + 8);
  if (block.readBigUInt64LE(0) !== BigInt(blockSize)) return null;

  // Walk length-prefixed ID/value pairs inside APK Signing Block
  let pos = 8;
  const pairsEnd = 8 + blockSize - 24;
  while (pos + 12 <= pairsEnd) {
    const pairLen = Number(block.readBigUInt64LE(pos));
    if (pairLen < 4 || pos + 8 + pairLen > pairsEnd) break;
    const id = block.readUInt32LE(pos + 8);
    if (id === APK_V2_BLOCK_ID || id === APK_V3_BLOCK_ID) {
      const value = block.subarray(pos + 12, pos + 8 + pairLen);
      const cert = tryExtractFirstCertFromV2V3Value(value);
      if (cert) return { cert, scheme: "v2_v3" };
    }
    pos += 8 + pairLen;
  }
  return null;
}

function tryExtractFirstCertFromV2V3Value(value: Buffer): X509Certificate | null {
  try {
    // signers seq -> first signer -> signedData -> digests seq -> certificates seq -> first cert DER
    if (value.length < 16) return null;
    let p = 4; // signers length
    const firstSignerLen = value.readUInt32LE(p);
    p += 4;
    if (p + firstSignerLen > value.length) return null;
    const signedDataLen = value.readUInt32LE(p);
    p += 4;
    if (p + signedDataLen > value.length) return null;
    const signedData = value.subarray(p, p + signedDataLen);

    let sp = 0;
    const digestsLen = signedData.readUInt32LE(sp);
    sp += 4 + digestsLen;
    if (sp + 8 > signedData.length) return null;
    const certsSeqLen = signedData.readUInt32LE(sp);
    sp += 4;
    if (sp + certsSeqLen > signedData.length || certsSeqLen < 4) return null;
    const firstCertLen = signedData.readUInt32LE(sp);
    sp += 4;
    if (sp + firstCertLen > signedData.length) return null;
    const certDer = signedData.subarray(sp, sp + firstCertLen);
    return new X509Certificate(certDer);
  } catch {
    return null;
  }
}

/**
 * Fallback v1 JAR signer extractor: scans PKCS#7 DER block in META-INF/*.RSA|*.DSA|*.EC
 * for embedded X.509 Certificate SEQUENCE tags (`0x30 0x82 ...`).
 */
function tryExtractV1SigningCertificate(
  fd: number,
  entries: ZipEntry[]
): { cert: X509Certificate; scheme: "v1_jar" } | null {
  const sigEntry = entries.find((e) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(e.name));
  if (!sigEntry) return null;
  const der = readZipEntryData(fd, sigEntry, 512 * 1024);
  if (!der) return null;

  for (let i = 0; i < der.length - 64; i++) {
    if (der[i] !== 0x30 || der[i + 1] !== 0x82) continue;
    const contentLen = der.readUInt16BE(i + 2);
    const totalLen = 4 + contentLen;
    if (contentLen > 200 && i + totalLen <= der.length) {
      try {
        const candidate = new X509Certificate(der.subarray(i, i + totalLen));
        return { cert: candidate, scheme: "v1_jar" };
      } catch {
        // Keep scanning for the embedded X.509 certificate
      }
    }
  }
  return null;
}

export interface ValidateApkOptions {
  filePath: string;
  expectedPackageId: string;
  expectedVersionName?: string;
  expectedVersionCode?: number;
  expectedCertSha256?: string | null;
  expectedSha256?: string | null;
  maxSizeBytes: number;
  previousPublishedVersionCode?: number | null;
}

export async function validateApkFile(opts: ValidateApkOptions): Promise<ApkValidationReport> {
  const checks: ApkValidationCheck[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  const stat = fs.statSync(opts.filePath);
  const fileSizeBytes = stat.size;
  const sha256Hex = await sha256File(opts.filePath);

  const sizeOk = fileSizeBytes > 0 && fileSizeBytes <= opts.maxSizeBytes;
  checks.push({
    name: "File size limit",
    passed: sizeOk,
    detail: sizeOk
      ? `${(fileSizeBytes / (1024 * 1024)).toFixed(2)} MB (limit ${(opts.maxSizeBytes / (1024 * 1024)).toFixed(0)} MB)`
      : `Invalid size: ${fileSizeBytes} bytes`,
  });
  if (!sizeOk) errors.push("APK file size is empty or exceeds the maximum allowed limit.");

  if (opts.expectedSha256) {
    const match = sha256Hex.toLowerCase() === opts.expectedSha256.toLowerCase();
    checks.push({
      name: "Expected SHA-256 checksum",
      passed: match,
      detail: match ? "Matches supplied SHA-256 checksum" : "Uploaded file SHA-256 mismatch",
    });
    if (!match) errors.push("Uploaded APK checksum does not match expected SHA-256.");
  }

  let parsedPackageId: string | null = null;
  let parsedVersionName: string | null = null;
  let parsedVersionCode: number | null = null;
  let hasAndroidManifest = false;
  let hasDex = false;
  let hasResourcesArsc = false;
  let signingScheme: ApkValidationReport["signingScheme"] = "none";
  let signingCertSha256: string | null = null;
  let signingCertSubject: string | null = null;
  let requiresCertVerification = false;
  const normalizedExpectedCert = normalizeCertFingerprint(opts.expectedCertSha256);

  const fd = fs.openSync(opts.filePath, "r");
  try {
    const zip = parseZipCentralDirectory(fd, fileSizeBytes);
    checks.push({
      name: "APK ZIP container structure",
      passed: Boolean(zip),
      detail: zip
        ? `Valid ZIP central directory (${zip.entries.length} entries)`
        : "Not a valid ZIP/APK archive (rejected renamed or corrupted file)",
    });
    if (!zip) {
      errors.push("File is not a valid Android APK/ZIP archive.");
    } else {
      const manifestEntry = zip.entries.find((e) => e.name === "AndroidManifest.xml");
      hasAndroidManifest = Boolean(manifestEntry);
      hasDex = zip.entries.some((e) => /^classes\d*\.dex$/.test(e.name));
      hasResourcesArsc = zip.entries.some((e) => e.name === "resources.arsc");

      const structOk = hasAndroidManifest && hasDex && hasResourcesArsc;
      checks.push({
        name: "Required Android APK entries",
        passed: structOk,
        detail: `Manifest: ${hasAndroidManifest ? "ok" : "missing"}, DEX: ${hasDex ? "ok" : "missing"}, Resources: ${hasResourcesArsc ? "ok" : "missing"}`,
      });
      if (!structOk) {
        errors.push("APK is missing required Android entries (AndroidManifest.xml, classes.dex, or resources.arsc).");
      }

      if (manifestEntry) {
        const manifestBuf = readZipEntryData(fd, manifestEntry);
        if (manifestBuf) {
          const parsed = parseBinaryAndroidManifest(manifestBuf);
          parsedPackageId = parsed.packageId;
          parsedVersionName = parsed.versionName;
          parsedVersionCode = parsed.versionCode;
        }
      }

      const pkgOk = parsedPackageId === opts.expectedPackageId;
      checks.push({
        name: "Application / Package ID",
        passed: pkgOk,
        detail: parsedPackageId
          ? `${parsedPackageId}${pkgOk ? " (matches Nodus)" : ` (expected ${opts.expectedPackageId})`}`
          : "Could not parse package ID from AndroidManifest.xml",
      });
      if (!pkgOk) {
        errors.push(
          `Package ID mismatch: APK has "${parsedPackageId ?? "unknown"}", expected "${opts.expectedPackageId}".`
        );
      }

      const verOk =
        parsedVersionCode !== null &&
        parsedVersionCode > 0 &&
        Boolean(parsedVersionName && parsedVersionName.trim().length > 0);
      checks.push({
        name: "Parsed version metadata",
        passed: verOk,
        detail: verOk
          ? `v${parsedVersionName} (versionCode ${parsedVersionCode})`
          : "Missing or invalid versionName/versionCode in AndroidManifest.xml",
      });
      if (!verOk) {
        errors.push("Could not extract valid versionName and versionCode from APK manifest.");
      }

      if (opts.expectedVersionCode !== undefined && parsedVersionCode !== null) {
        const vcMatch = parsedVersionCode === opts.expectedVersionCode;
        checks.push({
          name: "Manifest versionCode matches form",
          passed: vcMatch,
          detail: vcMatch
            ? `Matches (${parsedVersionCode})`
            : `APK has ${parsedVersionCode}, form supplied ${opts.expectedVersionCode}`,
        });
        if (!vcMatch) {
          errors.push(
            `Version code mismatch: APK manifest contains ${parsedVersionCode}, not ${opts.expectedVersionCode}.`
          );
        }
      }

      if (opts.expectedVersionName !== undefined && parsedVersionName !== null) {
        const vnMatch = parsedVersionName === opts.expectedVersionName;
        checks.push({
          name: "Manifest versionName matches form",
          passed: vnMatch,
          detail: vnMatch
            ? `Matches (${parsedVersionName})`
            : `APK has "${parsedVersionName}", form supplied "${opts.expectedVersionName}"`,
        });
        if (!vnMatch) {
          errors.push(
            `Version name mismatch: APK manifest contains "${parsedVersionName}", not "${opts.expectedVersionName}".`
          );
        }
      }

      if (
        opts.previousPublishedVersionCode !== undefined &&
        opts.previousPublishedVersionCode !== null &&
        parsedVersionCode !== null
      ) {
        const monotonic = parsedVersionCode > opts.previousPublishedVersionCode;
        checks.push({
          name: "Monotonic versionCode check",
          passed: monotonic,
          detail: monotonic
            ? `${parsedVersionCode} > previous ${opts.previousPublishedVersionCode}`
            : `${parsedVersionCode} must be greater than previous ${opts.previousPublishedVersionCode}`,
        });
        if (!monotonic) {
          errors.push(
            `Version code (${parsedVersionCode}) must be greater than the previously published version (${opts.previousPublishedVersionCode}) on this channel.`
          );
        }
      }

      const certInfo =
        extractV2V3SigningCertificate(fd, zip.centralDirOffset) ??
        tryExtractV1SigningCertificate(fd, zip.entries);

      if (certInfo) {
        signingScheme = certInfo.scheme;
        signingCertSha256 = normalizeCertFingerprint(certInfo.cert.fingerprint256);
        signingCertSubject = certInfo.cert.subject?.replace(/\n/g, ", ") ?? null;
      }

      const hasCert = Boolean(signingCertSha256);
      checks.push({
        name: "APK signing certificate present",
        passed: hasCert,
        detail: hasCert
          ? `Found (${signingScheme === "v2_v3" ? "APK Sig Block v2/v3" : "v1 JAR"}): ${signingCertSha256}`
          : "No valid APK signing certificate found (unsigned APK rejected)",
      });
      if (!hasCert) {
        errors.push("APK is unsigned or uses an unrecognized signature structure.");
      } else if (normalizedExpectedCert) {
        const certMatches = signingCertSha256 === normalizedExpectedCert;
        checks.push({
          name: "Trusted release certificate match",
          passed: certMatches,
          detail: certMatches
            ? "Matches trusted Nodus release certificate"
            : `Mismatch! APK cert ${signingCertSha256} != trusted ${normalizedExpectedCert}`,
        });
        if (!certMatches) {
          errors.push(
            "APK signing certificate does NOT match the existing trusted Nodus release certificate. Publication blocked."
          );
        }
      } else {
        requiresCertVerification = true;
        warnings.push(
          "No trusted release certificate is established yet (set ANDROID_EXPECTED_CERT_SHA256 on Render or explicitly verify this initial fingerprint before publishing)."
        );
        checks.push({
          name: "Trusted release certificate match",
          passed: true,
          detail: `Awaiting initial developer confirmation for ${signingCertSha256}`,
        });
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  return {
    valid: errors.length === 0,
    requiresCertVerification,
    parsedPackageId,
    parsedVersionName,
    parsedVersionCode,
    fileSizeBytes,
    sha256Hex,
    signingScheme,
    signingCertSha256,
    signingCertSubject,
    expectedCertSha256: normalizedExpectedCert,
    hasAndroidManifest,
    hasDex,
    hasResourcesArsc,
    checks,
    errors,
    warnings,
    validatedAt: new Date().toISOString(),
    verificationNote:
      "Server-side validator checks ZIP container, required Android entries, binary AndroidManifest.xml, SHA-256 checksum, and X.509 certificate fingerprint. Run `apksigner verify` during CI/local build for full cryptographic v2/v3 block digest verification.",
  };
}
