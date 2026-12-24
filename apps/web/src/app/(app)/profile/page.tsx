"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Calendar,
  CheckCircle2,
  Mail,
  Save,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { Profile, UpdateProfileInput } from "@nodus/shared-types";
import { UpdateProfileSchema } from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Input,
  Label,
  Switch,
  Textarea,
} from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { apiRequest } from "@/lib/api-client";
import { formatMemberSince } from "@/lib/utils";

export default function ProfilePage() {
  const { configured, session, user, profile, setProfile, activeDevice } = useAuth();
  const [usernameStatus, setUsernameStatus] = useState<{
    checking: boolean;
    available?: boolean;
    reason?: string | null;
  }>({ checking: false });

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<UpdateProfileInput>({
    resolver: zodResolver(UpdateProfileSchema),
    defaultValues: {
      displayName: profile?.displayName ?? "",
      username: profile?.username ?? "",
      bio: profile?.bio ?? "",
      statusText: profile?.statusText ?? "",
      isDiscoverable: profile?.isDiscoverable ?? true,
    },
  });

  useEffect(() => {
    if (profile) {
      reset({
        displayName: profile.displayName,
        username: profile.username,
        bio: profile.bio,
        statusText: profile.statusText,
        isDiscoverable: profile.isDiscoverable,
      });
    }
  }, [profile, reset]);

  const watchedUsername = watch("username");
  const isDiscoverable = watch("isDiscoverable") ?? true;

  useEffect(() => {
    const candidate = (watchedUsername ?? "").trim().toLowerCase();
    if (!candidate || candidate === profile?.username || candidate.length < 3) {
      setUsernameStatus({ checking: false });
      return;
    }

    const timer = setTimeout(async () => {
      setUsernameStatus({ checking: true });
      try {
        const res = await apiRequest<{
          valid: boolean;
          available: boolean;
          reason: string | null;
        }>(`/api/v1/profiles/check-username?username=${encodeURIComponent(candidate)}`, {
          token: session?.access_token,
        });
        setUsernameStatus({
          checking: false,
          available: res.valid && res.available,
          reason: res.reason,
        });
      } catch {
        setUsernameStatus({ checking: false });
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [watchedUsername, profile?.username, session?.access_token]);

  const onSubmit = async (values: UpdateProfileInput) => {
    if (!session?.access_token) {
      toast.error("Sign in with a configured Supabase account to save profile changes.");
      return;
    }

    try {
      const data = await apiRequest<{ profile: Profile }>("/api/v1/profiles/me", {
        method: "PATCH",
        token: session.access_token,
        body: values,
      });
      setProfile(data.profile);
      reset({
        displayName: data.profile.displayName,
        username: data.profile.username,
        bio: data.profile.bio,
        statusText: data.profile.statusText,
        isDiscoverable: data.profile.isDiscoverable,
      });
      toast.success("Profile updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save profile.");
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Profile</h1>
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          Manage your public identity, unique @username, status, and discoverability.
        </p>
      </div>

      {!configured && <ConfigurationNotice />}

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Summary Card */}
        <GlassPanel variant="strong" className="p-6 lg:col-span-4 space-y-5 h-fit">
          <div className="flex flex-col items-center text-center gap-3">
            <Avatar
              name={profile?.displayName ?? user?.email ?? "Nodus"}
              src={profile?.avatarUrl}
              size="xl"
              presence={user ? "online" : undefined}
            />
            <div>
              <h2 className="font-display text-lg font-bold">
                {profile?.displayName ?? (user ? "Loading..." : "Not signed in")}
              </h2>
              <p className="font-mono text-xs" style={{ color: "var(--accent-400)" }}>
                {profile ? `@${profile.username}` : "—"}
              </p>
            </div>
            {profile?.statusText && (
              <p
                className="rounded-full border border-[var(--glass-border)] px-3 py-1 text-xs"
                style={{ color: "var(--text-secondary)", background: "var(--input-bg)" }}
              >
                {profile.statusText}
              </p>
            )}
          </div>

          <dl className="space-y-3 border-t border-[var(--glass-border)] pt-4 text-xs">
            <div className="flex items-center gap-2.5">
              <Mail className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
              <span className="truncate">{user?.email ?? "No email connected"}</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Calendar className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
              <span>Joined {formatMemberSince(profile?.createdAt ?? user?.created_at)}</span>
            </div>
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
              <span className="capitalize">
                Status: {profile?.accountStatus ?? (user ? "active" : "—")}
              </span>
            </div>
            {activeDevice && (
              <div className="pt-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
                Active device: {activeDevice.deviceName}
              </div>
            )}
          </dl>

          <Link
            href="/settings?tab=sessions"
            className="glass-panel glass-interactive flex h-9 w-full items-center justify-center rounded-xl text-xs font-medium"
          >
            Manage devices &amp; sessions
          </Link>
        </GlassPanel>

        {/* Edit Form */}
        <GlassPanel className="p-6 lg:col-span-8">
          <h2 className="font-display text-base font-bold mb-5">Edit Profile Details</h2>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prof-display">Display name</Label>
                <Input
                  id="prof-display"
                  disabled={!user}
                  hasError={Boolean(errors.displayName)}
                  {...register("displayName")}
                />
                {errors.displayName && (
                  <p className="text-xs text-red-400">{errors.displayName.message}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="prof-username">Unique username</Label>
                <Input
                  id="prof-username"
                  disabled={!user}
                  autoCapitalize="none"
                  hasError={Boolean(errors.username) || usernameStatus.available === false}
                  {...register("username")}
                />
                {errors.username ? (
                  <p className="text-xs text-red-400">{errors.username.message}</p>
                ) : usernameStatus.checking ? (
                  <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                    Checking availability...
                  </p>
                ) : usernameStatus.available === true ? (
                  <p className="flex items-center gap-1 text-xs text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Available
                  </p>
                ) : usernameStatus.available === false ? (
                  <p className="flex items-center gap-1 text-xs text-red-400">
                    <XCircle className="h-3.5 w-3.5" />
                    {usernameStatus.reason ?? "Unavailable"}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prof-status">Status message</Label>
              <Input
                id="prof-status"
                disabled={!user}
                placeholder="What are you working on?"
                hasError={Boolean(errors.statusText)}
                {...register("statusText")}
              />
              {errors.statusText && (
                <p className="text-xs text-red-400">{errors.statusText.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prof-bio">About / Bio</Label>
              <Textarea
                id="prof-bio"
                disabled={!user}
                placeholder="Tell people a little about yourself..."
                hasError={Boolean(errors.bio)}
                {...register("bio")}
              />
              {errors.bio && (
                <p className="text-xs text-red-400">{errors.bio.message}</p>
              )}
            </div>

            <div
              className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
              style={{ background: "var(--input-bg)" }}
            >
              <div>
                <p className="text-sm font-medium">Discoverable profile</p>
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  Allow other Nodus users to find you by @username.
                </p>
              </div>
              <Switch
                checked={isDiscoverable}
                disabled={!user}
                label="Discoverable profile"
                onCheckedChange={(val) =>
                  setValue("isDiscoverable", val, { shouldDirty: true })
                }
              />
            </div>

            <div className="flex justify-end pt-2">
              <Button
                type="submit"
                loading={isSubmitting}
                disabled={!user || !isDirty || usernameStatus.available === false}
              >
                <Save className="h-4 w-4" />
                Save changes
              </Button>
            </div>
          </form>
        </GlassPanel>
      </div>
    </div>
  );
}
