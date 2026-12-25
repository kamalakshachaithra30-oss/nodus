import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  BarChart3,
  BellOff,
  Calendar,
  CheckCircle2,
  ExternalLink,
  Link2,
  LogOut,
  Pencil,
  Plus,
  Search,
  Share2,
  Shield,
  Trash2,
  UserCheck,
  UserMinus,
  X,
} from "lucide-react-native";
import type {
  GroupEventRecord,
  GroupInvitationRecord,
  GroupMemberRecord,
  GroupRecord,
  JoinRequestRecord,
  ModerationActionRecord,
  PollRecord,
} from "@nodus/shared-types";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { loadMessages } from "@/lib/db/sqlite";
import {
  canActOnMember,
  enqueuePendingEventRsvp,
  enqueuePendingPollVote,
  extractSharedLinks,
  loadPendingEventRsvps,
  loadPendingPollVotes,
  removePendingEventRsvp,
  removePendingPollVote,
  sortMembersByRole,
  type SharedLinkItem,
} from "@/lib/group-cache";

type InfoTab = "members" | "invites" | "polls" | "events" | "media";

interface GroupInfoModalProps {
  group: GroupRecord | null;
  accessToken: string | null;
  userId: string | null;
  deviceId: string | null;
  onClose: () => void;
  onGroupChanged: () => void;
  onMuteToggle: (conversationId: string, hours: number | null) => void;
}

export function GroupInfoModal({
  group,
  accessToken,
  userId,
  deviceId,
  onClose,
  onGroupChanged,
  onMuteToggle,
}: GroupInfoModalProps) {
  const { tokens } = useTheme();
  const [tab, setTab] = useState<InfoTab>("members");
  const [busy, setBusy] = useState(false);

  const [members, setMembers] = useState<GroupMemberRecord[]>([]);
  const [memberSearch, setMemberSearch] = useState("");
  const [invites, setInvites] = useState<GroupInvitationRecord[]>([]);
  const [joinRequests, setJoinRequests] = useState<JoinRequestRecord[]>([]);
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);
  const [inviteExpiryHours, setInviteExpiryHours] = useState<number>(168);
  const [inviteMaxUses, setInviteMaxUses] = useState<number | null>(null);

  const [polls, setPolls] = useState<PollRecord[]>([]);
  const [pendingVoteIds, setPendingVoteIds] = useState<Set<string>>(new Set());
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptionsText, setPollOptionsText] = useState("Option A\nOption B");
  const [pollMulti, setPollMulti] = useState(false);
  const [pollAnon, setPollAnon] = useState(false);

  const [events, setEvents] = useState<GroupEventRecord[]>([]);
  const [pendingRsvpIds, setPendingRsvpIds] = useState<Set<string>>(new Set());
  const [eventOpen, setEventOpen] = useState(false);
  const [evTitle, setEvTitle] = useState("");
  const [evDesc, setEvDesc] = useState("");
  const [evWhen, setEvWhen] = useState(() =>
    new Date(Date.now() + 24 * 3600_000).toISOString().slice(0, 16)
  );
  const [evLocation, setEvLocation] = useState("");

  const [links, setLinks] = useState<SharedLinkItem[]>([]);
  const [modLogs, setModLogs] = useState<ModerationActionRecord[]>([]);

  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editRules, setEditRules] = useState("");

  const myRole = group?.myRole ?? null;
  const isOwner = myRole === "owner";
  const isAdminOrOwner = myRole === "owner" || myRole === "admin";
  const isModOrAbove = isAdminOrOwner || myRole === "moderator";

  const hydrateAll = useCallback(async () => {
    if (!group || !accessToken || !userId) return;
    setEditName(group.name);
    setEditDesc(group.description ?? "");
    setEditRules(group.rules ?? "");

    const [pVotes, pRsvps] = await Promise.all([
      loadPendingPollVotes(userId),
      loadPendingEventRsvps(userId),
    ]);
    setPendingVoteIds(new Set(pVotes.filter((v) => v.groupId === group.id).map((v) => v.pollId)));
    setPendingRsvpIds(new Set(pRsvps.filter((r) => r.groupId === group.id).map((r) => r.eventId)));

    // Drain queued offline votes / RSVPs whenever modal opens online
    for (const v of pVotes.filter((x) => x.groupId === group.id)) {
      await mobileApiRequest(`/api/v1/groups/polls/${v.pollId}/vote`, {
        method: "POST",
        token: accessToken,
        deviceId,
        body: { optionIds: v.optionIds },
      })
        .then(() => removePendingPollVote(userId, v.pollId))
        .catch(() => {});
    }
    for (const r of pRsvps.filter((x) => x.groupId === group.id)) {
      await mobileApiRequest(`/api/v1/groups/events/${r.eventId}/rsvp`, {
        method: "POST",
        token: accessToken,
        deviceId,
        body: { status: r.status },
      })
        .then(() => removePendingEventRsvp(userId, r.eventId))
        .catch(() => {});
    }

    // Load local shared links from actual cached group messages
    const localMsgs = await loadMessages(userId, group.conversationId, 120).catch(() => []);
    setLinks(extractSharedLinks(localMsgs));

    await Promise.all([
      mobileApiRequest<{ members: GroupMemberRecord[] }>(`/api/v1/groups/${group.id}/members`, {
        token: accessToken,
        deviceId,
      })
        .then((r) => setMembers(sortMembersByRole(r.members)))
        .catch(() => {}),
      mobileApiRequest<{ polls: PollRecord[] }>(`/api/v1/groups/${group.id}/polls`, {
        token: accessToken,
        deviceId,
      })
        .then((r) => setPolls(r.polls))
        .catch(() => {}),
      mobileApiRequest<{ events: GroupEventRecord[] }>(`/api/v1/groups/${group.id}/events`, {
        token: accessToken,
        deviceId,
      })
        .then((r) => setEvents(r.events))
        .catch(() => {}),
      isAdminOrOwner
        ? mobileApiRequest<{ invitations: GroupInvitationRecord[] }>(
            `/api/v1/groups/${group.id}/invitations`,
            { token: accessToken, deviceId }
          )
            .then((r) => setInvites(r.invitations))
            .catch(() => {})
        : Promise.resolve(),
      isAdminOrOwner
        ? mobileApiRequest<{ requests: JoinRequestRecord[] }>(
            `/api/v1/groups/${group.id}/join-requests`,
            { token: accessToken, deviceId }
          )
            .then((r) => setJoinRequests(r.requests))
            .catch(() => {})
        : Promise.resolve(),
      isModOrAbove
        ? mobileApiRequest<{ actions: ModerationActionRecord[] }>(
            `/api/v1/groups/${group.id}/moderation`,
            { token: accessToken, deviceId }
          )
            .then((r) => setModLogs(r.actions))
            .catch(() => {})
        : Promise.resolve(),
    ]);
  }, [group, accessToken, userId, deviceId, isAdminOrOwner, isModOrAbove]);

  useEffect(() => {
    if (group) {
      setTab("members");
      setGeneratedInvite(null);
      setEditing(false);
      void hydrateAll();
    }
  }, [group, hydrateAll]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.username.toLowerCase().includes(q) ||
        m.role.toLowerCase().includes(q)
    );
  }, [members, memberSearch]);

  if (!group) return null;

  const handleSaveDetails = async () => {
    if (!accessToken || editName.trim().length < 2) return;
    setBusy(true);
    try {
      await mobileApiRequest(`/api/v1/groups/${group.id}`, {
        method: "PATCH",
        token: accessToken,
        deviceId,
        body: {
          name: editName.trim(),
          description: editDesc.trim(),
          rules: editRules.trim(),
        },
      });
      setEditing(false);
      onGroupChanged();
      Alert.alert("Updated", "Group information saved.");
    } catch (err) {
      Alert.alert("Update failed", err instanceof Error ? err.message : "Could not update group.");
    } finally {
      setBusy(false);
    }
  };

  const openMemberActions = (m: GroupMemberRecord) => {
    if (!accessToken || !userId || !canActOnMember(myRole, m.role, m.userId === userId)) return;
    const buttons: Array<{ text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }> = [];

    const setRole = (role: "admin" | "moderator" | "member" | "restricted") => {
      void mobileApiRequest(`/api/v1/groups/${group.id}/members/${m.userId}/role`, {
        method: "PATCH",
        token: accessToken,
        deviceId,
        body: { role },
      })
        .then(() => {
          void hydrateAll();
          onGroupChanged();
        })
        .catch((err: unknown) =>
          Alert.alert("Role error", err instanceof Error ? err.message : "Permission denied.")
        );
    };

    if (isOwner && m.role !== "admin") {
      buttons.push({ text: "Promote to Admin", onPress: () => setRole("admin") });
    }
    if (isOwner && m.role === "admin") {
      buttons.push({ text: "Demote to Member", onPress: () => setRole("member") });
    }
    if (isAdminOrOwner && m.role !== "moderator" && m.role !== "admin") {
      buttons.push({ text: "Promote to Moderator", onPress: () => setRole("moderator") });
    }
    if (isAdminOrOwner && m.role === "moderator") {
      buttons.push({ text: "Demote to Member", onPress: () => setRole("member") });
    }
    if (m.role !== "restricted") {
      buttons.push({ text: "Restrict Messaging", onPress: () => setRole("restricted") });
    } else {
      buttons.push({ text: "Restore Member", onPress: () => setRole("member") });
    }
    if (isOwner) {
      buttons.push({
        text: "Transfer Ownership",
        onPress: () =>
          Alert.alert(
            "Transfer Ownership?",
            `Make ${m.displayName} the Owner of "${group.name}"? You will become an Admin.`,
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Transfer",
                style: "destructive",
                onPress: () =>
                  void mobileApiRequest(`/api/v1/groups/${group.id}/transfer-ownership`, {
                    method: "POST",
                    token: accessToken,
                    deviceId,
                    body: { newOwnerUserId: m.userId },
                  })
                    .then(() => {
                      void hydrateAll();
                      onGroupChanged();
                    })
                    .catch((e: unknown) =>
                      Alert.alert("Failed", e instanceof Error ? e.message : "Error.")
                    ),
              },
            ]
          ),
      });
    }
    buttons.push({
      text: "Remove from Group",
      style: "destructive",
      onPress: () =>
        void mobileApiRequest(`/api/v1/groups/${group.id}/members/${m.userId}`, {
          method: "DELETE",
          token: accessToken,
          deviceId,
        })
          .then(() => {
            void hydrateAll();
            onGroupChanged();
          })
          .catch((e: unknown) =>
            Alert.alert("Remove failed", e instanceof Error ? e.message : "Permission denied.")
          ),
    });
    if (isAdminOrOwner) {
      buttons.push({
        text: "Ban Member",
        style: "destructive",
        onPress: () =>
          void mobileApiRequest(`/api/v1/groups/${group.id}/bans`, {
            method: "POST",
            token: accessToken,
            deviceId,
            body: { userId: m.userId, reason: "Removed by group admin" },
          })
            .then(() => {
              void hydrateAll();
              onGroupChanged();
            })
            .catch((e: unknown) =>
              Alert.alert("Ban failed", e instanceof Error ? e.message : "Permission denied.")
            ),
      });
    }
    buttons.push({ text: "Cancel", style: "cancel" });
    Alert.alert(m.displayName, `@${m.username} · ${m.role}`, buttons);
  };

  const handleGenerateInvite = async () => {
    if (!accessToken) return;
    setBusy(true);
    try {
      const res = await mobileApiRequest<{ invitation: GroupInvitationRecord }>(
        `/api/v1/groups/${group.id}/invitations`,
        {
          method: "POST",
          token: accessToken,
          deviceId,
          body: { expiresInHours: inviteExpiryHours, maxUses: inviteMaxUses },
        }
      );
      if (res.invitation.token) setGeneratedInvite(res.invitation.token);
      void hydrateAll();
    } catch (err) {
      Alert.alert("Invite failed", err instanceof Error ? err.message : "Permission denied.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvite = (inviteId: string) => {
    if (!accessToken) return;
    void mobileApiRequest(`/api/v1/groups/${group.id}/invitations/${inviteId}`, {
      method: "DELETE",
      token: accessToken,
      deviceId,
    })
      .then(() => hydrateAll())
      .catch(() => Alert.alert("Error", "Could not revoke invitation."));
  };

  const handleRespondJoinReq = (reqId: string, action: "approve" | "reject") => {
    if (!accessToken) return;
    void mobileApiRequest(`/api/v1/groups/${group.id}/join-requests/${reqId}/respond`, {
      method: "POST",
      token: accessToken,
      deviceId,
      body: { action },
    })
      .then(() => {
        void hydrateAll();
        onGroupChanged();
      })
      .catch(() => Alert.alert("Error", "Could not process request."));
  };

  const handleCreatePoll = async () => {
    if (!accessToken) return;
    const opts = pollOptionsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (pollQuestion.trim().length < 3 || opts.length < 2) {
      Alert.alert("Invalid poll", "Enter a question and at least 2 options (one per line).");
      return;
    }
    setBusy(true);
    try {
      await mobileApiRequest(`/api/v1/groups/${group.id}/polls`, {
        method: "POST",
        token: accessToken,
        deviceId,
        body: {
          question: pollQuestion.trim(),
          options: opts.slice(0, 10),
          allowMultiple: pollMulti,
          isAnonymous: pollAnon,
        },
      });
      setPollOpen(false);
      setPollQuestion("");
      setPollOptionsText("Option A\nOption B");
      void hydrateAll();
    } catch (err) {
      Alert.alert("Poll failed", err instanceof Error ? err.message : "Could not create poll.");
    } finally {
      setBusy(false);
    }
  };

  const handleVote = async (poll: PollRecord, optionId: string) => {
    if (!accessToken || !userId) return;
    const nextIds = poll.allowMultiple
      ? poll.options.some((o) => o.id === optionId && o.votedByMe)
        ? poll.options.filter((o) => o.votedByMe && o.id !== optionId).map((o) => o.id)
        : [...poll.options.filter((o) => o.votedByMe).map((o) => o.id), optionId]
      : [optionId];
    if (nextIds.length === 0) return;

    try {
      const res = await mobileApiRequest<{ poll: PollRecord }>(
        `/api/v1/groups/polls/${poll.id}/vote`,
        {
          method: "POST",
          token: accessToken,
          deviceId,
          body: { optionIds: nextIds },
        }
      );
      setPolls((prev) => prev.map((p) => (p.id === poll.id ? res.poll : p)));
      setPendingVoteIds((prev) => {
        const next = new Set(prev);
        next.delete(poll.id);
        return next;
      });
    } catch {
      await enqueuePendingPollVote(userId, { pollId: poll.id, groupId: group.id, optionIds: nextIds });
      setPendingVoteIds((prev) => new Set(prev).add(poll.id));
      Alert.alert("Queued offline", "Your vote is saved and will submit when back online.");
    }
  };

  const handleCreateEvent = async () => {
    if (!accessToken || evTitle.trim().length < 2) {
      Alert.alert("Invalid event", "Enter a title (at least 2 characters).");
      return;
    }
    const parsedDate = new Date(evWhen);
    if (Number.isNaN(parsedDate.getTime())) {
      Alert.alert("Invalid date", "Use YYYY-MM-DDTHH:MM format.");
      return;
    }
    setBusy(true);
    try {
      await mobileApiRequest(`/api/v1/groups/${group.id}/events`, {
        method: "POST",
        token: accessToken,
        deviceId,
        body: {
          title: evTitle.trim(),
          description: evDesc.trim(),
          startsAt: parsedDate.toISOString(),
          locationOrLink: evLocation.trim(),
        },
      });
      setEventOpen(false);
      setEvTitle("");
      setEvDesc("");
      setEvLocation("");
      void hydrateAll();
    } catch (err) {
      Alert.alert("Event failed", err instanceof Error ? err.message : "Could not create event.");
    } finally {
      setBusy(false);
    }
  };

  const handleRsvp = async (ev: GroupEventRecord, status: "going" | "maybe" | "declined") => {
    if (!accessToken || !userId) return;
    try {
      const res = await mobileApiRequest<{ event: GroupEventRecord }>(
        `/api/v1/groups/events/${ev.id}/rsvp`,
        {
          method: "POST",
          token: accessToken,
          deviceId,
          body: { status },
        }
      );
      setEvents((prev) => prev.map((e) => (e.id === ev.id ? res.event : e)));
      setPendingRsvpIds((prev) => {
        const next = new Set(prev);
        next.delete(ev.id);
        return next;
      });
    } catch {
      await enqueuePendingEventRsvp(userId, { eventId: ev.id, groupId: group.id, status });
      setPendingRsvpIds((prev) => new Set(prev).add(ev.id));
      Alert.alert("Queued offline", "Your RSVP is saved and will sync when back online.");
    }
  };

  const handleLeave = () => {
    Alert.alert("Leave group?", `Leave "${group.name}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Leave",
        style: "destructive",
        onPress: () => {
          if (!accessToken) return;
          void mobileApiRequest(`/api/v1/groups/${group.id}/leave`, {
            method: "POST",
            token: accessToken,
            deviceId,
          })
            .then(() => {
              onClose();
              onGroupChanged();
            })
            .catch((e: unknown) =>
              Alert.alert("Cannot leave", e instanceof Error ? e.message : "Transfer ownership first.")
            );
        },
      },
    ]);
  };

  const handleDeleteGroup = () => {
    Alert.alert(
      "Delete group permanently?",
      `Delete "${group.name}" for all ${group.memberCount} members? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            if (!accessToken) return;
            void mobileApiRequest(`/api/v1/groups/${group.id}`, {
              method: "DELETE",
              token: accessToken,
              deviceId,
            })
              .then(() => {
                onClose();
                onGroupChanged();
              })
              .catch((e: unknown) =>
                Alert.alert("Delete failed", e instanceof Error ? e.message : "Owner required.")
              );
          },
        },
      ]
    );
  };

  const TABS: Array<{ id: InfoTab; label: string }> = [
    { id: "members", label: "Members" },
    { id: "invites", label: "Invites" },
    { id: "polls", label: `Polls (${polls.length})` },
    { id: "events", label: `Events (${events.length})` },
    { id: "media", label: "Links & Log" },
  ];

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
              borderColor: tokens.glassBorder,
            },
          ]}
        >
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
                {group.name}
              </Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                {group.category} · {group.memberCount} members · {group.visibility} · {myRole ?? "member"}
              </Text>
            </View>
            {isAdminOrOwner && (
              <Pressable onPress={() => setEditing((v) => !v)} style={styles.iconBtn}>
                <Pencil size={16} color={tokens.accent.main} />
              </Pressable>
            )}
            <Pressable
              onPress={() => onMuteToggle(group.conversationId, 8)}
              style={styles.iconBtn}
            >
              <BellOff size={16} color={tokens.textSecondary} />
            </Pressable>
            <Pressable onPress={onClose} style={styles.iconBtn}>
              <X size={20} color={tokens.textMuted} />
            </Pressable>
          </View>

          {/* Edit group info panel */}
          {editing ? (
            <View style={{ gap: 8 }}>
              <TextInput
                value={editName}
                onChangeText={setEditName}
                placeholder="Group name"
                placeholderTextColor={tokens.textMuted}
                style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
              />
              <TextInput
                value={editDesc}
                onChangeText={setEditDesc}
                placeholder="Description"
                placeholderTextColor={tokens.textMuted}
                multiline
                style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
              />
              <TextInput
                value={editRules}
                onChangeText={setEditRules}
                placeholder="Group rules (optional)"
                placeholderTextColor={tokens.textMuted}
                multiline
                style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
              />
              <Pressable
                disabled={busy}
                onPress={() => void handleSaveDetails()}
                style={[styles.primaryBtn, { backgroundColor: tokens.accent.main }]}
              >
                <Text style={styles.primaryText}>{busy ? "Saving..." : "Save Details"}</Text>
              </Pressable>
            </View>
          ) : group.description ? (
            <Text style={[styles.desc, { color: tokens.textSecondary }]}>{group.description}</Text>
          ) : null}

          {/* Tabs */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabBar}>
            {TABS.map((t) => (
              <Pressable
                key={t.id}
                onPress={() => setTab(t.id)}
                style={[
                  styles.tabChip,
                  {
                    backgroundColor: tab === t.id ? tokens.accent.main : tokens.inputBg,
                    borderColor: tab === t.id ? tokens.accent.main : tokens.glassBorder,
                  },
                ]}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: tab === t.id ? "#fff" : tokens.textSecondary }}>
                  {t.label}
                </Text>
              </Pressable>
            ))}
          </ScrollView>

          <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ gap: 8, paddingBottom: 8 }}>
            {tab === "members" && (
              <>
                <View style={[styles.searchBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
                  <Search size={14} color={tokens.textMuted} />
                  <TextInput
                    placeholder="Search members..."
                    placeholderTextColor={tokens.textMuted}
                    value={memberSearch}
                    onChangeText={setMemberSearch}
                    style={{ flex: 1, fontSize: 13, color: tokens.textPrimary }}
                  />
                </View>
                {filteredMembers.map((m) => {
                  const manageable = canActOnMember(myRole, m.role, m.userId === userId);
                  return (
                    <Pressable
                      key={m.userId}
                      onPress={() => manageable && openMemberActions(m)}
                      style={[styles.rowCard, { borderColor: tokens.glassBorder }]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                          {m.displayName} {m.userId === userId ? "(You)" : ""}
                        </Text>
                        <Text style={[styles.sub, { color: tokens.textMuted }]}>@{m.username}</Text>
                      </View>
                      <Text
                        style={[
                          styles.badge,
                          {
                            color: m.role === "owner" ? "#f59e0b" : tokens.accent.main,
                            borderColor: tokens.glassBorder,
                          },
                        ]}
                      >
                        {m.role}
                      </Text>
                    </Pressable>
                  );
                })}
              </>
            )}

            {tab === "invites" && (
              <>
                {isAdminOrOwner ? (
                  <>
                    <View style={styles.inlineRow}>
                      {[24, 168, 720].map((hrs) => (
                        <Pressable
                          key={hrs}
                          onPress={() => setInviteExpiryHours(hrs)}
                          style={[
                            styles.miniChip,
                            {
                              backgroundColor: inviteExpiryHours === hrs ? tokens.accent.soft : tokens.inputBg,
                              borderColor: inviteExpiryHours === hrs ? tokens.accent.main : tokens.glassBorder,
                            },
                          ]}
                        >
                          <Text style={{ fontSize: 11, fontWeight: "600", color: tokens.textPrimary }}>
                            {hrs === 24 ? "24h" : hrs === 168 ? "7d" : "30d"}
                          </Text>
                        </Pressable>
                      ))}
                      {[1, 5, null].map((mu) => (
                        <Pressable
                          key={String(mu)}
                          onPress={() => setInviteMaxUses(mu)}
                          style={[
                            styles.miniChip,
                            {
                              backgroundColor: inviteMaxUses === mu ? tokens.accent.soft : tokens.inputBg,
                              borderColor: inviteMaxUses === mu ? tokens.accent.main : tokens.glassBorder,
                            },
                          ]}
                        >
                          <Text style={{ fontSize: 11, fontWeight: "600", color: tokens.textPrimary }}>
                            {mu === null ? "∞ uses" : `${mu} max`}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleGenerateInvite()}
                      style={[styles.primaryBtn, { backgroundColor: tokens.accent.main }]}
                    >
                      <View style={styles.inlineRow}>
                        <Link2 size={15} color="#fff" />
                        <Text style={styles.primaryText}>Generate Invite Token</Text>
                      </View>
                    </Pressable>
                    {generatedInvite && (
                      <View style={[styles.rowCard, { flexDirection: "column", alignItems: "stretch", borderColor: tokens.accent.main }]}>
                        <Text selectable style={{ color: tokens.textPrimary, fontFamily: "monospace", fontSize: 11 }}>
                          {generatedInvite}
                        </Text>
                        <Pressable
                          onPress={() =>
                            void Share.share({
                              message: `Join "${group.name}" on Nodus:\nnodus://group/join?token=${encodeURIComponent(generatedInvite)}`,
                            })
                          }
                          style={[styles.miniChip, { alignSelf: "flex-start", backgroundColor: tokens.accent.main, borderColor: tokens.accent.main, marginTop: 6 }]}
                        >
                          <View style={styles.inlineRow}>
                            <Share2 size={12} color="#fff" />
                            <Text style={{ color: "#fff", fontSize: 12, fontWeight: "700" }}>Share Invite Link</Text>
                          </View>
                        </Pressable>
                      </View>
                    )}

                    {joinRequests.filter((r) => r.status === "pending").length > 0 && (
                      <View style={{ gap: 6, marginTop: 4 }}>
                        <Text style={[styles.sectionLabel, { color: tokens.textPrimary }]}>Pending Join Requests</Text>
                        {joinRequests
                          .filter((r) => r.status === "pending")
                          .map((r) => (
                            <View key={r.id} style={[styles.rowCard, { borderColor: tokens.glassBorder }]}>
                              <View style={{ flex: 1 }}>
                                <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>{r.displayName}</Text>
                                <Text style={[styles.sub, { color: tokens.textMuted }]}>{r.note || `@${r.username}`}</Text>
                              </View>
                              <Pressable onPress={() => handleRespondJoinReq(r.id, "approve")} style={styles.iconBtn}>
                                <UserCheck size={16} color={tokens.success} />
                              </Pressable>
                              <Pressable onPress={() => handleRespondJoinReq(r.id, "reject")} style={styles.iconBtn}>
                                <UserMinus size={16} color={tokens.danger} />
                              </Pressable>
                            </View>
                          ))}
                      </View>
                    )}

                    <Text style={[styles.sectionLabel, { color: tokens.textPrimary, marginTop: 4 }]}>
                      Recent Invitations ({invites.length})
                    </Text>
                    {invites.map((inv) => (
                      <View key={inv.id} style={[styles.rowCard, { borderColor: tokens.glassBorder }]}>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                            Uses: {inv.usesCount}{inv.maxUses ? ` / ${inv.maxUses}` : ""}
                          </Text>
                          <Text style={[styles.sub, { color: inv.revokedAt ? tokens.danger : tokens.textMuted }]}>
                            {inv.revokedAt
                              ? "Revoked"
                              : `Expires ${new Date(inv.expiresAt).toLocaleDateString()}`}
                          </Text>
                        </View>
                        {!inv.revokedAt && (
                          <Pressable onPress={() => handleRevokeInvite(inv.id)} style={styles.miniChip}>
                            <Text style={{ fontSize: 11, fontWeight: "700", color: tokens.danger }}>Revoke</Text>
                          </Pressable>
                        )}
                      </View>
                    ))}
                  </>
                ) : (
                  <Text style={[styles.desc, { color: tokens.textSecondary }]}>
                    Only group admins and the owner can create or revoke invitation tokens.
                  </Text>
                )}
              </>
            )}

            {tab === "polls" && (
              <>
                <Pressable
                  onPress={() => setPollOpen((v) => !v)}
                  style={[styles.miniChip, { alignSelf: "flex-start", backgroundColor: tokens.accent.soft, borderColor: tokens.accent.main }]}
                >
                  <View style={styles.inlineRow}>
                    <Plus size={13} color={tokens.accent.main} />
                    <Text style={{ color: tokens.accent.main, fontSize: 12, fontWeight: "700" }}>
                      {pollOpen ? "Cancel" : "Create Poll"}
                    </Text>
                  </View>
                </Pressable>
                {pollOpen && (
                  <View style={[styles.rowCard, { flexDirection: "column", alignItems: "stretch", gap: 6, borderColor: tokens.accent.main }]}>
                    <TextInput
                      placeholder="Poll question..."
                      placeholderTextColor={tokens.textMuted}
                      value={pollQuestion}
                      onChangeText={setPollQuestion}
                      style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
                    />
                    <TextInput
                      placeholder="One option per line..."
                      placeholderTextColor={tokens.textMuted}
                      value={pollOptionsText}
                      onChangeText={setPollOptionsText}
                      multiline
                      style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder, minHeight: 72 }]}
                    />
                    <View style={styles.switchLine}>
                      <Text style={{ fontSize: 12, color: tokens.textPrimary }}>Allow multiple choices</Text>
                      <Switch value={pollMulti} onValueChange={setPollMulti} />
                    </View>
                    <View style={styles.switchLine}>
                      <Text style={{ fontSize: 12, color: tokens.textPrimary }}>Anonymous poll</Text>
                      <Switch value={pollAnon} onValueChange={setPollAnon} />
                    </View>
                    <Pressable disabled={busy} onPress={() => void handleCreatePoll()} style={[styles.primaryBtn, { backgroundColor: tokens.accent.main }]}>
                      <Text style={styles.primaryText}>Post Poll</Text>
                    </Pressable>
                  </View>
                )}
                {polls.length === 0 ? (
                  <Text style={[styles.desc, { color: tokens.textMuted }]}>No polls yet.</Text>
                ) : (
                  polls.map((poll) => {
                    const total = poll.options.reduce((s, o) => s + o.voteCount, 0);
                    const pending = pendingVoteIds.has(poll.id);
                    return (
                      <View key={poll.id} style={[styles.rowCard, { flexDirection: "column", alignItems: "stretch", gap: 6, borderColor: tokens.glassBorder }]}>
                        <View style={styles.inlineRow}>
                          <BarChart3 size={14} color={tokens.accent.main} />
                          <Text style={[styles.rowTitle, { color: tokens.textPrimary, flex: 1 }]}>{poll.question}</Text>
                        </View>
                        <Text style={[styles.sub, { color: tokens.textMuted }]}>
                          {total} vote(s) · {poll.allowMultiple ? "Multi-choice" : "Single choice"}
                          {pending ? " · Pending sync" : ""}
                        </Text>
                        {poll.options.map((opt) => {
                          const pct = total > 0 ? Math.round((opt.voteCount / total) * 100) : 0;
                          return (
                            <Pressable
                              key={opt.id}
                              onPress={() => void handleVote(poll, opt.id)}
                              style={[
                                styles.pollOpt,
                                {
                                  borderColor: opt.votedByMe ? tokens.accent.main : tokens.glassBorder,
                                  backgroundColor: opt.votedByMe ? tokens.accent.soft : tokens.inputBg,
                                },
                              ]}
                            >
                              <View style={[styles.inlineRow, { flex: 1 }]}>
                                {opt.votedByMe && <CheckCircle2 size={13} color={tokens.accent.main} />}
                                <Text style={{ color: tokens.textPrimary, fontSize: 13, flex: 1 }}>{opt.text}</Text>
                              </View>
                              <Text style={{ color: tokens.textSecondary, fontSize: 11, fontWeight: "700" }}>
                                {opt.voteCount} ({pct}%)
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    );
                  })
                )}
              </>
            )}

            {tab === "events" && (
              <>
                <Pressable
                  onPress={() => setEventOpen((v) => !v)}
                  style={[styles.miniChip, { alignSelf: "flex-start", backgroundColor: tokens.accent.soft, borderColor: tokens.accent.main }]}
                >
                  <View style={styles.inlineRow}>
                    <Plus size={13} color={tokens.accent.main} />
                    <Text style={{ color: tokens.accent.main, fontSize: 12, fontWeight: "700" }}>
                      {eventOpen ? "Cancel" : "Create Event"}
                    </Text>
                  </View>
                </Pressable>
                {eventOpen && (
                  <View style={[styles.rowCard, { flexDirection: "column", alignItems: "stretch", gap: 6, borderColor: tokens.accent.main }]}>
                    <TextInput
                      placeholder="Event title"
                      placeholderTextColor={tokens.textMuted}
                      value={evTitle}
                      onChangeText={setEvTitle}
                      style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
                    />
                    <TextInput
                      placeholder="YYYY-MM-DDTHH:MM"
                      placeholderTextColor={tokens.textMuted}
                      value={evWhen}
                      onChangeText={setEvWhen}
                      style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
                    />
                    <TextInput
                      placeholder="Location or meeting link"
                      placeholderTextColor={tokens.textMuted}
                      value={evLocation}
                      onChangeText={setEvLocation}
                      style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
                    />
                    <TextInput
                      placeholder="Description (optional)"
                      placeholderTextColor={tokens.textMuted}
                      value={evDesc}
                      onChangeText={setEvDesc}
                      multiline
                      style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
                    />
                    <Pressable disabled={busy} onPress={() => void handleCreateEvent()} style={[styles.primaryBtn, { backgroundColor: tokens.accent.main }]}>
                      <Text style={styles.primaryText}>Create Event</Text>
                    </Pressable>
                  </View>
                )}
                {events.length === 0 ? (
                  <Text style={[styles.desc, { color: tokens.textMuted }]}>No events scheduled.</Text>
                ) : (
                  events.map((ev) => (
                    <View key={ev.id} style={[styles.rowCard, { flexDirection: "column", alignItems: "stretch", gap: 6, borderColor: tokens.glassBorder }]}>
                      <View style={styles.inlineRow}>
                        <Calendar size={14} color={tokens.accent.main} />
                        <Text style={[styles.rowTitle, { color: tokens.textPrimary, flex: 1 }]}>{ev.title}</Text>
                      </View>
                      <Text style={[styles.sub, { color: tokens.textMuted }]}>
                        {new Date(ev.startsAt).toLocaleString()}
                        {ev.locationOrLink ? ` · ${ev.locationOrLink}` : ""}
                        {pendingRsvpIds.has(ev.id) ? " · Pending sync" : ""}
                      </Text>
                      {ev.description ? (
                        <Text style={[styles.desc, { color: tokens.textSecondary }]}>{ev.description}</Text>
                      ) : null}
                      <View style={styles.inlineRow}>
                        {(["going", "maybe", "declined"] as const).map((s) => (
                          <Pressable
                            key={s}
                            onPress={() => void handleRsvp(ev, s)}
                            style={[
                              styles.miniChip,
                              {
                                backgroundColor: ev.myRsvp === s ? tokens.accent.main : tokens.inputBg,
                                borderColor: ev.myRsvp === s ? tokens.accent.main : tokens.glassBorder,
                              },
                            ]}
                          >
                            <Text style={{ fontSize: 11, fontWeight: "700", color: ev.myRsvp === s ? "#fff" : tokens.textSecondary, textTransform: "capitalize" }}>
                              {s === "declined" ? "No" : s} ({ev.counts[s]})
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  ))
                )}
              </>
            )}

            {tab === "media" && (
              <>
                <Text style={[styles.sectionLabel, { color: tokens.textPrimary }]}>
                  Shared Links ({links.length})
                </Text>
                {links.length === 0 ? (
                  <Text style={[styles.desc, { color: tokens.textMuted }]}>
                    No links found in locally synced messages yet.
                  </Text>
                ) : (
                  links.map((lk) => (
                    <Pressable
                      key={lk.id}
                      onPress={() => void Linking.openURL(lk.url).catch(() => {})}
                      style={[styles.rowCard, { borderColor: tokens.glassBorder }]}
                    >
                      <ExternalLink size={14} color={tokens.accent.main} />
                      <Text numberOfLines={1} style={{ color: tokens.accent.main, fontSize: 12, flex: 1 }}>
                        {lk.url}
                      </Text>
                    </Pressable>
                  ))
                )}

                {isModOrAbove && (
                  <>
                    <Text style={[styles.sectionLabel, { color: tokens.textPrimary, marginTop: 8 }]}>
                      Moderation Audit Log ({modLogs.length})
                    </Text>
                    {modLogs.slice(0, 15).map((log) => (
                      <View key={log.id} style={[styles.rowCard, { borderColor: tokens.glassBorder }]}>
                        <Shield size={13} color={tokens.textMuted} />
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.rowTitle, { color: tokens.textPrimary, fontSize: 12 }]}>
                            {log.actionType}: {log.reason}
                          </Text>
                          <Text style={[styles.sub, { color: tokens.textMuted }]}>
                            {new Date(log.createdAt).toLocaleString()}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </>
                )}
              </>
            )}
          </ScrollView>

          {/* Footer actions */}
          <View style={styles.inlineRow}>
            <Pressable onPress={handleLeave} style={[styles.dangerBtn, { borderColor: tokens.danger, flex: 1 }]}>
              <LogOut size={14} color={tokens.danger} />
              <Text style={{ color: tokens.danger, fontSize: 13, fontWeight: "700" }}>Leave</Text>
            </Pressable>
            {isOwner && (
              <Pressable onPress={handleDeleteGroup} style={[styles.dangerBtn, { borderColor: tokens.danger, backgroundColor: "rgba(239,68,68,0.12)", flex: 1 }]}>
                <Trash2 size={14} color={tokens.danger} />
                <Text style={{ color: tokens.danger, fontSize: 13, fontWeight: "700" }}>Delete Group</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "flex-end" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, padding: 16, gap: 10, maxHeight: "90%" },
  header: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { fontSize: 18, fontWeight: "800" },
  sub: { fontSize: 11 },
  desc: { fontSize: 12, lineHeight: 17 },
  iconBtn: { padding: 6 },
  tabBar: { gap: 8, paddingVertical: 2 },
  tabChip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 10, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6 },
  rowCard: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, borderWidth: 1, padding: 10 },
  rowTitle: { fontSize: 13, fontWeight: "700" },
  badge: { fontSize: 10, fontWeight: "700", textTransform: "capitalize", borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  sectionLabel: { fontSize: 12, fontWeight: "700" },
  input: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  primaryBtn: { borderRadius: 12, paddingVertical: 11, alignItems: "center" },
  primaryText: { color: "#fff", fontSize: 13, fontWeight: "700" },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  miniChip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5 },
  switchLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  pollOpt: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, gap: 6 },
  dangerBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderRadius: 12, paddingVertical: 10 },
});
