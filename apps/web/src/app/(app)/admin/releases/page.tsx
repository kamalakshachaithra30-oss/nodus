"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  FileArchive,
  Pencil,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type {
  ApkValidationReport,
  AppReleaseChannel,
  AppReleaseChannelPointer,
  AppReleaseRecord,
  AppReleaseStatus,
  AppReleaseSummaryStats,
  SignedReleaseDownloadResponse,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { ApiClientError, apiRequest } from "@/lib/api-client";

const CHANNEL_LABELS: Record<AppReleaseChannel, string> = {
  internal: "Internal Testing",
  beta: "Beta",
  production: "Production",
};

const STATUS_STYLE: Record<AppReleaseStatus, string> = {
  uploading: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  draft: "bg-slate-500/15 text-slate-300 border-slate-500/30",
  validated: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  published: "bg-blue-500/20 text-blue-300 border-blue-500/40",
  disabled: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  rolled_back: "bg-purple-500/15 text-purple-300 border-purple-500/30",
  failed: "bg-red-500/15 text-red-300 border-red-500/30",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function computeFileSha256Hex(file: File): Promise<string | undefined> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

export default function AppReleaseManagerPage() {
  const { session, user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState<string | null>(null);
  const [releases, setReleases] = useState<AppReleaseRecord[]>([]);
  const [channels, setChannels] = useState<AppReleaseChannelPointer[]>([]);
  const [summary, setSummary] = useState<AppReleaseSummaryStats | null>(null);
  const [channelFilter, setChannelFilter] = useState<AppReleaseChannel | "all">("all");

  // Upload form state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [channel, setChannel] = useState<AppReleaseChannel>("production");
  const [versionName, setVersionName] = useState("");
  const [versionCode, setVersionCode] = useState("");
  const [title, setTitle] = useState("");
  const [releaseNotes, setReleaseNotes] = useState("");
  const [minSupportedVersionCode, setMinSupportedVersionCode] = useState("1");
  const [isMandatory, setIsMandatory] = useState(false);
  const [scheduledPublishAt, setScheduledPublishAt] = useState("");

  // Upload progress & active validation state
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadBytes, setUploadBytes] = useState<{ loaded: number; total: number }>({ loaded: 0, total: 0 });
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const [activeRelease, setActiveRelease] = useState<AppReleaseRecord | null>(null);
  const [confirmInitialCert, setConfirmInitialCert] = useState(false);

  // Edit modal state
  const [editing, setEditing] = useState<AppReleaseRecord | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editMinVc, setEditMinVc] = useState("1");
  const [editMandatory, setEditMandatory] = useState(false);

  const loadData = useCallback(async () => {
    if (!session) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setForbidden(null);
    try {
      const data = await apiRequest<{
        releases: AppReleaseRecord[];
        channels: AppReleaseChannelPointer[];
        summary: AppReleaseSummaryStats;
      }>("/api/v1/admin/app-releases", { token: session.access_token });
      setReleases(data.releases);
      setChannels(data.channels);
      setSummary(data.summary);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(err.message);
      } else {
        toast.error(err instanceof Error ? err.message : "Failed to load releases.");
      }
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredReleases = useMemo(
    () =>
      channelFilter === "all"
        ? releases
        : releases.filter((r) => r.channel === channelFilter),
    [releases, channelFilter]
  );

  const handleFilePick = (file: File | null) => {
    setSelectedFile(file);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".apk")) {
      toast.error("Please select a genuine Android .apk file.");
      setSelectedFile(null);
      return;
    }
    const verMatch = file.name.match(/(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)/);
    if (verMatch?.[1] && !versionName) {
      setVersionName(verMatch[1]);
      if (!title) setTitle(`Nodus Android v${verMatch[1]}`);
    }
  };

  const handleUploadAndValidate = async (saveAsDraft: boolean) => {
    if (!session) return;
    if (!selectedFile) {
      toast.error("Select an APK file first.");
      return;
    }
    const parsedVc = Number(versionCode);
    const parsedMinVc = Number(minSupportedVersionCode);
    if (!versionName.trim() || !Number.isInteger(parsedVc) || parsedVc <= 0) {
      toast.error("Enter a valid semantic version name (e.g. 0.6.0) and positive integer version code.");
      return;
    }
    if (!title.trim()) {
      toast.error("Enter a release title.");
      return;
    }

    setUploading(true);
    setUploadPercent(0);
    setUploadBytes({ loaded: 0, total: selectedFile.size });
    setConfirmInitialCert(false);
    setUploadStage("Requesting authorized Supabase upload URL...");

    let createdReleaseId: string | null = null;

    try {
      const safeName = selectedFile.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const authResp = await apiRequest<{
        release: AppReleaseRecord;
        upload: { bucket: string; path: string; signedUrl: string; token: string };
      }>("/api/v1/admin/app-releases/upload-url", {
        method: "POST",
        token: session.access_token,
        body: {
          platform: "android",
          channel,
          versionName: versionName.trim(),
          versionCode: parsedVc,
          title: title.trim(),
          releaseNotes: releaseNotes.trim(),
          apkFilename: safeName.toLowerCase().endsWith(".apk") ? safeName : `${safeName}.apk`,
          fileSizeBytes: selectedFile.size,
          minSupportedVersionCode: Number.isInteger(parsedMinVc) && parsedMinVc > 0 ? parsedMinVc : 1,
          isMandatory,
          scheduledPublishAt: scheduledPublishAt
            ? new Date(scheduledPublishAt).toISOString()
            : null,
          saveAsDraft,
        },
      });
      createdReleaseId = authResp.release.id;
      setActiveRelease(authResp.release);

      // Compute client-side SHA-256 while preparing direct upload
      setUploadStage("Computing local SHA-256 checksum...");
      const localSha256 = await computeFileSha256Hex(selectedFile);

      // Upload binary directly from browser -> private Supabase Storage signed URL
      // (avoids loading a 75–250 MB APK into Render RAM)
      setUploadStage("Uploading APK directly to Supabase Storage...");
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhrRef.current = xhr;
        xhr.open("PUT", authResp.upload.signedUrl);
        xhr.setRequestHeader("Content-Type", "application/vnd.android.package-archive");
        xhr.setRequestHeader("x-upsert", "false");
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) {
            setUploadBytes({ loaded: ev.loaded, total: ev.total });
            setUploadPercent(Math.round((ev.loaded / ev.total) * 100));
          }
        };
        xhr.onload = () => {
          xhrRef.current = null;
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            const raw = xhr.responseText || "Rejected";
            if (/EntityTooLarge|maximum allowed size|Payload too large/i.test(raw) || xhr.status === 413) {
              reject(
                new Error(
                  `APK (${formatBytes(selectedFile.size)}) exceeds the Supabase Storage upload size limit (50 MB on Free tier, or the bucket's configured file size limit). Upload the compressed build under 50 MB (e.g. Nodus-1.2.0.apk) or raise the limit in Supabase Storage.`
                )
              );
              return;
            }
            reject(
              new Error(`Supabase Storage upload failed (HTTP ${xhr.status}): ${raw}`)
            );
          }
        };
        xhr.onerror = () => {
          xhrRef.current = null;
          reject(new Error("Network error while uploading APK to Supabase Storage."));
        };
        xhr.onabort = () => {
          xhrRef.current = null;
          reject(new Error("Upload cancelled."));
        };
        xhr.send(selectedFile);
      });

      setUploadPercent(100);
      setUploadStage("Running server-side APK validation (ZIP, manifest, SHA-256, certificate)...");
      const complete = await apiRequest<{
        release: AppReleaseRecord;
        validation: ApkValidationReport;
      }>("/api/v1/admin/app-releases/complete-upload", {
        method: "POST",
        token: session.access_token,
        timeoutMs: 120_000,
        body: {
          releaseId: createdReleaseId,
          expectedSha256: localSha256,
        },
      });

      setActiveRelease(complete.release);

      if (saveAsDraft && complete.validation.valid) {
        const drafted = await apiRequest<{ release: AppReleaseRecord }>(
          `/api/v1/admin/app-releases/${createdReleaseId}/draft`,
          { method: "POST", token: session.access_token }
        );
        setActiveRelease(drafted.release);
        toast.success("APK uploaded, validated, and saved as draft.");
      } else if (complete.validation.valid) {
        toast.success("APK validated! Review the report below and click Publish.");
      } else {
        toast.error(complete.validation.errors[0] ?? "APK validation failed.");
      }

      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed.");
      if (createdReleaseId) {
        await loadData();
      }
    } finally {
      setUploading(false);
      setUploadStage(null);
      xhrRef.current = null;
    }
  };

  const handlePublish = async (release: AppReleaseRecord) => {
    if (!session) return;
    if (release.validationResult?.requiresCertVerification && !confirmInitialCert) {
      toast.error("Confirm the initial signing certificate fingerprint first.");
      return;
    }
    try {
      const resp = await apiRequest<{ release: AppReleaseRecord }>(
        "/api/v1/admin/app-releases/publish",
        {
          method: "POST",
          token: session.access_token,
          body: {
            releaseId: release.id,
            confirmInitialCertificate: Boolean(
              release.validationResult?.requiresCertVerification && confirmInitialCert
            ),
          },
        }
      );
      setActiveRelease(resp.release);
      toast.success(`Published v${resp.release.versionName} (${resp.release.channel})!`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Publish failed.");
    }
  };

  const handleRollback = async (release: AppReleaseRecord) => {
    if (!session) return;
    const confirmed = window.confirm(
      `Roll back ${CHANNEL_LABELS[release.channel]} to v${release.versionName} (versionCode ${release.versionCode})?\n\nHistorical APKs will NOT be deleted. Note: Android cannot downgrade devices already on a higher versionCode — to fix those devices, publish a new forward versionCode.`
    );
    if (!confirmed) return;
    try {
      const resp = await apiRequest<{ release: AppReleaseRecord; note: string }>(
        `/api/v1/admin/app-releases/${release.id}/rollback`,
        {
          method: "POST",
          token: session.access_token,
          body: { reason: "Developer dashboard rollback" },
        }
      );
      toast.success(resp.note);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Rollback failed.");
    }
  };

  const handleDisable = async (release: AppReleaseRecord) => {
    if (!session) return;
    if (!window.confirm(`Disable v${release.versionName} (${release.channel})?`)) return;
    try {
      await apiRequest(`/api/v1/admin/app-releases/${release.id}/disable`, {
        method: "POST",
        token: session.access_token,
      });
      toast.success(`Disabled v${release.versionName}.`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Disable failed.");
    }
  };

  const handleDeleteDraft = async (release: AppReleaseRecord) => {
    if (!session) return;
    if (!window.confirm(`Delete incomplete/draft release v${release.versionName} and remove its object from Supabase Storage?`)) {
      return;
    }
    try {
      await apiRequest(`/api/v1/admin/app-releases/${release.id}`, {
        method: "DELETE",
        token: session.access_token,
      });
      if (activeRelease?.id === release.id) setActiveRelease(null);
      toast.success("Draft deleted and storage object cleaned up.");
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const handleRevalidate = async (release: AppReleaseRecord) => {
    if (!session) return;
    try {
      const resp = await apiRequest<{ release: AppReleaseRecord; validation: ApkValidationReport }>(
        `/api/v1/admin/app-releases/${release.id}/validate`,
        { method: "POST", token: session.access_token, timeoutMs: 120_000 }
      );
      setActiveRelease(resp.release);
      if (resp.validation.valid) toast.success("APK validation passed.");
      else toast.error(resp.validation.errors[0] ?? "Validation failed.");
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Validation request failed.");
    }
  };

  const handleDownloadSigned = async (release: AppReleaseRecord) => {
    if (!session) return;
    try {
      const resp = await apiRequest<SignedReleaseDownloadResponse>(
        `/api/v1/admin/app-releases/${release.id}/download-url`,
        { token: session.access_token }
      );
      window.open(resp.signedDownloadUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate download URL.");
    }
  };

  const handleSaveEdit = async () => {
    if (!session || !editing) return;
    try {
      await apiRequest(`/api/v1/admin/app-releases/${editing.id}`, {
        method: "PATCH",
        token: session.access_token,
        body: {
          title: editTitle.trim(),
          releaseNotes: editNotes.trim(),
          minSupportedVersionCode: Number(editMinVc) || 1,
          isMandatory: editMandatory,
        },
      });
      toast.success("Release metadata updated.");
      setEditing(null);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Update failed.");
    }
  };

  if (!user) {
    return (
      <GlassPanel className="p-8 text-center">
        <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-amber-400" />
        <h1 className="text-xl font-bold">Developer Sign-In Required</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Sign in with an authorized developer or Super Admin account to manage Nodus Android releases.
        </p>
      </GlassPanel>
    );
  }

  if (forbidden) {
    return (
      <GlassPanel className="p-8 text-center">
        <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-red-400" />
        <h1 className="text-xl font-bold">Access Restricted</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          This page is only available to authorized administrators.
        </p>
      </GlassPanel>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">App Release Manager</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Publish signed Nodus Android APKs via Render backend and private Supabase Storage (<code>nodus-app-releases</code>).
          </p>
        </div>
        <Button variant="glass" size="sm" onClick={() => void loadData()} loading={loading}>
          <RefreshCw className="h-4 w-4" /> Refresh
        </Button>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <GlassPanel className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Production</p>
          <p className="mt-1 text-xl font-extrabold">
            {summary?.currentProductionVersion ? `v${summary.currentProductionVersion}` : "None"}
          </p>
          <p className="text-xs text-[var(--text-secondary)]">
            {summary?.currentProductionVersionCode ? `code ${summary.currentProductionVersionCode}` : "Not published"}
          </p>
        </GlassPanel>
        <GlassPanel className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Latest Beta</p>
          <p className="mt-1 text-xl font-extrabold">
            {summary?.latestBetaVersion ? `v${summary.latestBetaVersion}` : "None"}
          </p>
          <p className="text-xs text-[var(--text-secondary)]">
            {summary?.latestBetaVersionCode ? `code ${summary.latestBetaVersionCode}` : "No beta active"}
          </p>
        </GlassPanel>
        <GlassPanel className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Published</p>
          <p className="mt-1 text-xl font-extrabold">{summary?.totalPublishedReleases ?? 0}</p>
          <p className="text-xs text-[var(--text-secondary)]">total releases</p>
        </GlassPanel>
        <GlassPanel className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Downloads</p>
          <p className="mt-1 text-xl font-extrabold">{summary?.totalDownloads ?? 0}</p>
          <p className="text-xs text-[var(--text-secondary)]">APK downloads</p>
        </GlassPanel>
        <GlassPanel className="p-4 col-span-2 lg:col-span-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Latest Upload</p>
          <p className="mt-1 text-xl font-extrabold capitalize">{summary?.latestUploadStatus ?? "—"}</p>
          <p className="text-xs text-[var(--text-secondary)]">
            {summary?.storageConfigured ? "Storage ready" : "Storage missing env"}
          </p>
        </GlassPanel>
      </div>

      {/* Trusted Certificate Status */}
      <GlassPanel className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {summary?.trustedCertSha256 ? (
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400" />
          ) : (
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          )}
          <div className="min-w-0">
            <p className="text-sm font-semibold">
              Package: <code>{summary?.expectedPackageId ?? "app.nodus.mobile"}</code>
            </p>
            <p className="truncate text-xs text-[var(--text-secondary)]">
              {summary?.trustedCertSha256
                ? `Trusted cert SHA-256: ${summary.trustedCertSha256}`
                : "No trusted signing certificate established yet — first publish requires explicit fingerprint confirmation."}
            </p>
          </div>
        </div>
        <div className="flex gap-2 text-xs">
          {channels.map((c) => (
            <span
              key={c.channel}
              className="rounded-full border border-[var(--glass-border)] px-2.5 py-1 text-[var(--text-secondary)]"
            >
              {CHANNEL_LABELS[c.channel]}: {c.activeRelease ? `v${c.activeRelease.versionName}` : "empty"}
            </span>
          ))}
        </div>
      </GlassPanel>

      {/* APK Upload Form */}
      <GlassPanel variant="strong" className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Upload className="h-5 w-5 text-[var(--accent-400)]" />
          <h2 className="text-lg font-bold">Upload New Android APK</h2>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <label className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]">
              Signed Android APK File (.apk, max 250 MB)
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--glass-border-strong)] bg-[var(--input-bg)] px-4 py-3 text-sm hover:border-[var(--accent-400)]">
              <span className="flex items-center gap-2.5 truncate">
                <FileArchive className="h-5 w-5 shrink-0 text-[var(--accent-400)]" />
                {selectedFile
                  ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                  : "Click to choose signed Nodus APK binary..."}
              </span>
              <input
                type="file"
                accept=".apk,application/vnd.android.package-archive"
                className="hidden"
                disabled={uploading}
                onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Release Channel
            </label>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value as AppReleaseChannel)}
              disabled={uploading}
              className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--input-bg)] px-3 py-2.5 text-sm outline-none"
            >
              <option value="internal">Internal Testing</option>
              <option value="beta">Beta</option>
              <option value="production">Production</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Platform
            </label>
            <Input value="Android (app.nodus.mobile)" disabled />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Version Name (semver)
            </label>
            <Input
              placeholder="e.g. 0.6.0"
              value={versionName}
              onChange={(e) => setVersionName(e.target.value)}
              disabled={uploading}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Version Code (monotonic integer)
            </label>
            <Input
              type="number"
              placeholder="e.g. 6"
              value={versionCode}
              onChange={(e) => setVersionCode(e.target.value)}
              disabled={uploading}
            />
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Release Title
            </label>
            <Input
              placeholder="e.g. Nodus Android v0.6.0 — Faster messaging & calls"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={uploading}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Minimum Supported Version Code
            </label>
            <Input
              type="number"
              value={minSupportedVersionCode}
              onChange={(e) => setMinSupportedVersionCode(e.target.value)}
              disabled={uploading}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Publish Date (optional)
            </label>
            <Input
              type="datetime-local"
              value={scheduledPublishAt}
              onChange={(e) => setScheduledPublishAt(e.target.value)}
              disabled={uploading}
            />
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
              Release Notes
            </label>
            <Textarea
              rows={3}
              placeholder="List bug fixes, new features, and upgrade notes shown to users inside the Android app..."
              value={releaseNotes}
              onChange={(e) => setReleaseNotes(e.target.value)}
              disabled={uploading}
            />
          </div>

          <label className="md:col-span-2 flex items-center gap-2.5 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={isMandatory}
              onChange={(e) => setIsMandatory(e.target.checked)}
              disabled={uploading}
              className="h-4 w-4 accent-[var(--accent-500)]"
            />
            Mandatory update (prompts users with an unskippable update screen)
          </label>
        </div>

        {/* Upload Progress */}
        {(uploading || uploadStage) && (
          <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--input-bg)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold">{uploadStage ?? "Processing..."}</span>
              <span>
                {uploadPercent}% ({formatBytes(uploadBytes.loaded)} / {formatBytes(uploadBytes.total)})
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-[var(--accent-500)] transition-all duration-150"
                style={{ width: `${uploadPercent}%` }}
              />
            </div>
            {xhrRef.current && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => xhrRef.current?.abort()}
              >
                <X className="h-3.5 w-3.5" /> Cancel upload
              </Button>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => void handleUploadAndValidate(false)}
            loading={uploading}
            disabled={!selectedFile}
          >
            <Upload className="h-4 w-4" /> Upload &amp; Validate APK
          </Button>
          <Button
            variant="glass"
            onClick={() => void handleUploadAndValidate(true)}
            disabled={uploading || !selectedFile}
          >
            Save as Draft
          </Button>
        </div>
      </GlassPanel>

      {/* Active Validation Report */}
      {activeRelease?.validationResult && (
        <GlassPanel variant="strong" className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {activeRelease.validationResult.valid ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-400" />
              ) : (
                <XCircle className="h-5 w-5 text-red-400" />
              )}
              <h3 className="text-base font-bold">
                Validation Report — v{activeRelease.versionName} (code {activeRelease.versionCode})
              </h3>
            </div>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${STATUS_STYLE[activeRelease.status]}`}
            >
              {activeRelease.status.replace("_", " ")}
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {activeRelease.validationResult.checks.map((c) => (
              <div
                key={c.name}
                className="flex items-start gap-2 rounded-xl border border-[var(--glass-border)] p-2.5 text-xs"
              >
                {c.passed ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                )}
                <div className="min-w-0">
                  <p className="font-semibold">{c.name}</p>
                  <p className="break-all text-[var(--text-secondary)]">{c.detail}</p>
                </div>
              </div>
            ))}
          </div>

          <p className="text-[11px] break-all text-[var(--text-muted)]">
            SHA-256: <code>{activeRelease.validationResult.sha256Hex}</code>
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            {activeRelease.validationResult.verificationNote}
          </p>

          {activeRelease.validationResult.valid &&
            activeRelease.validationResult.requiresCertVerification &&
            activeRelease.status !== "published" && (
              <label className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmInitialCert}
                  onChange={(e) => setConfirmInitialCert(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-amber-500"
                />
                <span>
                  I verify this initial signing certificate fingerprint (
                  <code className="break-all">{activeRelease.signingCertSha256}</code>) belongs to
                  Nodus. Future releases will be blocked if signed by any different certificate.
                </span>
              </label>
            )}

          {activeRelease.validationResult.valid && activeRelease.status !== "published" && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void handlePublish(activeRelease)}>
                <Rocket className="h-4 w-4" /> Publish Release to {CHANNEL_LABELS[activeRelease.channel]}
              </Button>
            </div>
          )}
        </GlassPanel>
      )}

      {/* Release History */}
      <GlassPanel className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Release History</h2>
          <div className="flex gap-1.5">
            {(["all", "production", "beta", "internal"] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setChannelFilter(c)}
                className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold transition ${
                  channelFilter === c
                    ? "border-[var(--accent-400)] bg-[var(--accent-500)]/20 text-[var(--accent-300)]"
                    : "border-[var(--glass-border)] text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                {c === "all" ? "All" : CHANNEL_LABELS[c]}
              </button>
            ))}
          </div>
        </div>

        {filteredReleases.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">
            No Android releases yet on this filter.
          </p>
        ) : (
          <div className="space-y-3">
            {filteredReleases.map((r) => (
              <div
                key={r.id}
                className="rounded-xl border border-[var(--glass-border)] bg-[var(--input-bg)] p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-bold">
                        v{r.versionName} <span className="text-xs font-normal text-[var(--text-muted)]">(code {r.versionCode})</span>
                      </p>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${STATUS_STYLE[r.status]}`}>
                        {r.status.replace("_", " ")}
                      </span>
                      <span className="rounded-full border border-[var(--glass-border)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {CHANNEL_LABELS[r.channel]}
                      </span>
                      {r.isActiveForChannel && (
                        <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                          ACTIVE
                        </span>
                      )}
                      {r.isMandatory && (
                        <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[10px] font-bold text-red-300">
                          MANDATORY
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs font-medium">{r.title}</p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {formatBytes(r.fileSizeBytes)} · {r.downloadCount} downloads ·{" "}
                      {new Date(r.createdAt).toLocaleString()}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" variant="glass" onClick={() => setActiveRelease(r)}>
                      Inspect
                    </Button>
                    <Button size="sm" variant="glass" onClick={() => void handleDownloadSigned(r)}>
                      <Download className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="glass"
                      onClick={() => {
                        setEditing(r);
                        setEditTitle(r.title);
                        setEditNotes(r.releaseNotes);
                        setEditMinVc(String(r.minSupportedVersionCode));
                        setEditMandatory(r.isMandatory);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    {(r.status === "uploading" || r.status === "failed" || r.status === "draft") && (
                      <Button size="sm" variant="glass" onClick={() => void handleRevalidate(r)}>
                        Validate
                      </Button>
                    )}
                    {r.validationResult?.valid && r.status !== "published" && (
                      <Button size="sm" onClick={() => void handlePublish(r)}>
                        <Rocket className="h-3.5 w-3.5" /> Publish
                      </Button>
                    )}
                    {!r.isActiveForChannel &&
                      (r.status === "published" || r.status === "rolled_back" || r.status === "validated") && (
                        <Button size="sm" variant="glass" onClick={() => void handleRollback(r)}>
                          <RotateCcw className="h-3.5 w-3.5" /> Rollback
                        </Button>
                      )}
                    {r.status !== "disabled" && (
                      <Button size="sm" variant="ghost" onClick={() => void handleDisable(r)}>
                        <Ban className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {(r.status === "uploading" || r.status === "failed" || r.status === "draft") && (
                      <Button size="sm" variant="danger" onClick={() => void handleDeleteDraft(r)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </GlassPanel>

      {/* Edit Metadata Modal */}
      {editing && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <GlassPanel variant="strong" className="w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Edit Release v{editing.versionName}</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="cursor-pointer rounded-lg p-1 hover:bg-[var(--glass-surface-hover)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">Title</label>
              <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">Release Notes</label>
              <Textarea rows={4} value={editNotes} onChange={(e) => setEditNotes(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                Minimum Supported Version Code
              </label>
              <Input type="number" value={editMinVc} onChange={(e) => setEditMinVc(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={editMandatory}
                onChange={(e) => setEditMandatory(e.target.checked)}
              />
              Mandatory update
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              <Button onClick={() => void handleSaveEdit()}>Save changes</Button>
            </div>
          </GlassPanel>
        </div>
      )}
    </div>
  );
}
