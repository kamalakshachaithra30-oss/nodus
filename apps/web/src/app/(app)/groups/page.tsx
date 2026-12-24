"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  Calendar,
  Compass,
  Hash,
  KeyRound,
  Layers,
  MessageSquare,
  Plus,
  RefreshCw,
  Shield,
  Users,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import type {
  ChannelRecord,
  CommunityRecord,
  CommunityVisibility,
  GroupCategory,
  GroupEventRecord,
  GroupInvitationRecord,
  GroupMemberRecord,
  GroupRecord,
  PollRecord,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { apiRequest } from "@/lib/api-client";

type Tab = "groups" | "communities" | "discover" | "invite";

const CATEGORIES: GroupCategory[] = [
  "friends",
  "family",
  "college",
  "classrooms",
  "organizations",
  "teams",
  "events",
  "gaming",
  "public_interest",
  "custom",
];

const VISIBILITIES: CommunityVisibility[] = [
  "private",
  "public",
  "invite_only",
  "approval_required",
  "unlisted",
];

export default function GroupsPage() {
  const { configured, session } = useAuth();
  const [tab, setTab] = useState<Tab>("groups");
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [communities, setCommunities] = useState<CommunityRecord[]>([]);
  const [publicCommunities, setPublicCommunities] = useState<CommunityRecord[]>([]);
  const [loading, setLoading] = useState(false);

  // Create Group form
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [gName, setGName] = useState("");
  const [gDesc, setGDesc] = useState("");
  const [gCat, setGCat] = useState<GroupCategory>("teams");
  const [gVis, setGVis] = useState<CommunityVisibility>("private");

  // Create Community form
  const [showCreateComm, setShowCreateComm] = useState(false);
  const [cName, setCName] = useState("");
  const [cDesc, setCDesc] = useState("");
  const [cCat, setCCat] = useState<GroupCategory>("public_interest");
  const [cVis, setCVis] = useState<CommunityVisibility>("public");

  // Join via invite token
  const [inviteToken, setInviteToken] = useState("");
  const [discoverQuery, setDiscoverQuery] = useState("");

  // Selected Group management drawer
  const [selectedGroup, setSelectedGroup] = useState<GroupRecord | null>(null);
  const [members, setMembers] = useState<GroupMemberRecord[]>([]);
  const [invites, setInvites] = useState<GroupInvitationRecord[]>([]);
  const [latestInviteToken, setLatestInviteToken] = useState<string | null>(null);
  const [polls, setPolls] = useState<PollRecord[]>([]);
  const [events, setEvents] = useState<GroupEventRecord[]>([]);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOpt1, setPollOpt1] = useState("");
  const [pollOpt2, setPollOpt2] = useState("");
  const [eventTitle, setEventTitle] = useState("");

  // Selected Community channels drawer
  const [selectedComm, setSelectedComm] = useState<CommunityRecord | null>(null);
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [newChannelName, setNewChannelName] = useState("");

  const loadAll = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [gRes, cRes, dRes] = await Promise.all([
        apiRequest<{ groups: GroupRecord[] }>("/api/v1/groups", { token: session.access_token }),
        apiRequest<{ communities: CommunityRecord[] }>("/api/v1/communities", { token: session.access_token }),
        apiRequest<{ communities: CommunityRecord[] }>(
          `/api/v1/communities/discover?q=${encodeURIComponent(discoverQuery.trim())}`,
          { token: session.access_token }
        ),
      ]);
      setGroups(gRes.groups);
      setCommunities(cRes.communities);
      setPublicCommunities(dRes.communities);
    } catch {
      // Migration 0007 may not be applied yet
    } finally {
      setLoading(false);
    }
  }, [session, discoverQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openGroupPanel = async (g: GroupRecord) => {
    setSelectedGroup(g);
    setSelectedComm(null);
    setLatestInviteToken(null);
    if (!session) return;
    try {
      const [mRes, pRes, eRes] = await Promise.all([
        apiRequest<{ members: GroupMemberRecord[] }>(`/api/v1/groups/${g.id}/members`, { token: session.access_token }),
        apiRequest<{ polls: PollRecord[] }>(`/api/v1/groups/${g.id}/polls`, { token: session.access_token }),
        apiRequest<{ events: GroupEventRecord[] }>(`/api/v1/groups/${g.id}/events`, { token: session.access_token }),
      ]);
      setMembers(mRes.members);
      setPolls(pRes.polls);
      setEvents(eRes.events);
      if (g.myRole === "owner" || g.myRole === "admin") {
        const iRes = await apiRequest<{ invitations: GroupInvitationRecord[] }>(
          `/api/v1/groups/${g.id}/invitations`,
          { token: session.access_token }
        );
        setInvites(iRes.invitations);
      } else {
        setInvites([]);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load group details.");
    }
  };

  const openCommunityPanel = async (c: CommunityRecord) => {
    setSelectedComm(c);
    setSelectedGroup(null);
    if (!session) return;
    try {
      const res = await apiRequest<{ channels: ChannelRecord[] }>(
        `/api/v1/communities/${c.id}/channels`,
        { token: session.access_token }
      );
      setChannels(res.channels);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load channels.");
    }
  };

  const handleCreateGroup = async () => {
    if (!session || gName.trim().length < 2) return;
    try {
      await apiRequest("/api/v1/groups", {
        method: "POST",
        token: session.access_token,
        body: { name: gName.trim(), description: gDesc.trim(), category: gCat, visibility: gVis },
      });
      setGName("");
      setGDesc("");
      setShowCreateGroup(false);
      toast.success("Group created with unified conversation.");
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create group.");
    }
  };

  const handleCreateCommunity = async () => {
    if (!session || cName.trim().length < 2) return;
    try {
      await apiRequest("/api/v1/communities", {
        method: "POST",
        token: session.access_token,
        body: { name: cName.trim(), description: cDesc.trim(), category: cCat, visibility: cVis },
      });
      setCName("");
      setCDesc("");
      setShowCreateComm(false);
      toast.success("Community created with General & Announcements channels.");
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create community.");
    }
  };

  const handleCreateInvite = async () => {
    if (!session || !selectedGroup) return;
    try {
      const res = await apiRequest<{ invitation: GroupInvitationRecord }>(
        `/api/v1/groups/${selectedGroup.id}/invitations`,
        { method: "POST", token: session.access_token, body: { maxUses: 10, expiresInHours: 168 } }
      );
      setLatestInviteToken(res.invitation.token ?? null);
      toast.success("Invitation generated (shown once — token is hashed in DB).");
      void openGroupPanel(selectedGroup);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create invitation.");
    }
  };

  const handleJoinByInvite = async () => {
    if (!session || inviteToken.trim().length < 16) return;
    try {
      const res = await apiRequest<{ group: GroupRecord }>("/api/v1/groups/invitations/join", {
        method: "POST",
        token: session.access_token,
        body: { token: inviteToken.trim() },
      });
      setInviteToken("");
      toast.success(`Joined "${res.group.name}"!`);
      setTab("groups");
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Invalid, expired, or revoked invitation.");
    }
  };

  const handleCreatePoll = async () => {
    if (!session || !selectedGroup || !pollQuestion.trim() || !pollOpt1.trim() || !pollOpt2.trim()) return;
    try {
      await apiRequest(`/api/v1/groups/${selectedGroup.id}/polls`, {
        method: "POST",
        token: session.access_token,
        body: { question: pollQuestion.trim(), options: [pollOpt1.trim(), pollOpt2.trim()] },
      });
      setPollQuestion("");
      setPollOpt1("");
      setPollOpt2("");
      void openGroupPanel(selectedGroup);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create poll.");
    }
  };

  const handleVote = async (pollId: string, optionId: string) => {
    if (!session || !selectedGroup) return;
    try {
      await apiRequest(`/api/v1/groups/polls/${pollId}/vote`, {
        method: "POST",
        token: session.access_token,
        body: { optionIds: [optionId] },
      });
      void openGroupPanel(selectedGroup);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not submit vote.");
    }
  };

  const handleCreateEvent = async () => {
    if (!session || !selectedGroup || !eventTitle.trim()) return;
    try {
      await apiRequest(`/api/v1/groups/${selectedGroup.id}/events`, {
        method: "POST",
        token: session.access_token,
        body: {
          title: eventTitle.trim(),
          startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      });
      setEventTitle("");
      void openGroupPanel(selectedGroup);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create event.");
    }
  };

  const handleCreateChannel = async () => {
    if (!session || !selectedComm || newChannelName.trim().length < 2) return;
    try {
      await apiRequest(`/api/v1/communities/${selectedComm.id}/channels`, {
        method: "POST",
        token: session.access_token,
        body: { name: newChannelName.trim(), channelType: "topic" },
      });
      setNewChannelName("");
      void openCommunityPanel(selectedComm);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create channel.");
    }
  };

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <UsersRound className="h-6 w-6" style={{ color: "var(--accent-400)" }} />
            Groups & Communities
          </h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Role-based groups, multi-channel communities, polls, events, and invitations on one unified inbox.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="glass" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" onClick={() => setShowCreateGroup((v) => !v)}>
            <Plus className="h-4 w-4" /> New Group
          </Button>
          <Button variant="glass" size="sm" onClick={() => setShowCreateComm((v) => !v)}>
            <Layers className="h-4 w-4" /> New Community
          </Button>
        </div>
      </div>

      {/* Create Group Panel */}
      {showCreateGroup && (
        <GlassPanel className="p-4 space-y-3">
          <h2 className="text-sm font-semibold">Create Group</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input placeholder="Group name" value={gName} onChange={(e) => setGName(e.target.value)} />
            <Input placeholder="Short description" value={gDesc} onChange={(e) => setGDesc(e.target.value)} />
            <select value={gCat} onChange={(e) => setGCat(e.target.value as GroupCategory)} className="rounded-xl border px-3 py-2 text-xs" style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}
            </select>
            <select value={gVis} onChange={(e) => setGVis(e.target.value as CommunityVisibility)} className="rounded-xl border px-3 py-2 text-xs" style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}>
              {VISIBILITIES.map((v) => <option key={v} value={v}>{v.replaceAll("_", " ")}</option>)}
            </select>
          </div>
          <Button size="sm" onClick={() => void handleCreateGroup()}>Create Group</Button>
        </GlassPanel>
      )}

      {/* Create Community Panel */}
      {showCreateComm && (
        <GlassPanel className="p-4 space-y-3">
          <h2 className="text-sm font-semibold">Create Community</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input placeholder="Community name" value={cName} onChange={(e) => setCName(e.target.value)} />
            <Input placeholder="Description" value={cDesc} onChange={(e) => setCDesc(e.target.value)} />
            <select value={cCat} onChange={(e) => setCCat(e.target.value as GroupCategory)} className="rounded-xl border px-3 py-2 text-xs" style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}
            </select>
            <select value={cVis} onChange={(e) => setCVis(e.target.value as CommunityVisibility)} className="rounded-xl border px-3 py-2 text-xs" style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}>
              {VISIBILITIES.map((v) => <option key={v} value={v}>{v.replaceAll("_", " ")}</option>)}
            </select>
          </div>
          <Button size="sm" onClick={() => void handleCreateCommunity()}>Create Community</Button>
        </GlassPanel>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["groups", "My Groups", Users],
            ["communities", "My Communities", Layers],
            ["discover", "Discover Public", Compass],
            ["invite", "Join via Invite", KeyRound],
          ] as const
        ).map(([key, label, Icon]) => (
          <Button
            key={key}
            size="sm"
            variant={tab === key ? "primary" : "glass"}
            onClick={() => setTab(key)}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </Button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-5">
          {tab === "groups" &&
            (groups.length === 0 ? (
              <GlassPanel className="p-5 text-xs" style={{ color: "var(--text-muted)" }}>
                No groups yet. Click <strong>New Group</strong> to create one.
              </GlassPanel>
            ) : (
              groups.map((g) => (
                <GlassPanel key={g.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-sm">{g.name}</h3>
                      <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {g.category} · {g.memberCount} members · Role: {g.myRole} · Epoch {g.keyEpoch}
                      </p>
                    </div>
                    <div className="flex gap-1.5">
                      <Link
                        href={`/chats?c=${g.conversationId}`}
                        className="glass-panel glass-interactive inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
                      >
                        <MessageSquare className="h-3.5 w-3.5" /> Chat
                      </Link>
                      <Button size="sm" variant="glass" onClick={() => void openGroupPanel(g)}>
                        Manage
                      </Button>
                    </div>
                  </div>
                </GlassPanel>
              ))
            ))}

          {tab === "communities" &&
            (communities.length === 0 ? (
              <GlassPanel className="p-5 text-xs" style={{ color: "var(--text-muted)" }}>
                No communities yet. Create a community to organize multiple topic channels.
              </GlassPanel>
            ) : (
              communities.map((c) => (
                <GlassPanel key={c.id} className="p-4 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-sm">{c.name}</h3>
                    <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {c.visibility} · {c.memberCount} members · {c.channelCount} channels
                    </p>
                  </div>
                  <Button size="sm" variant="glass" onClick={() => void openCommunityPanel(c)}>
                    Channels
                  </Button>
                </GlassPanel>
              ))
            ))}

          {tab === "discover" && (
            <GlassPanel className="p-4 space-y-3">
              <Input
                placeholder="Search public communities..."
                value={discoverQuery}
                onChange={(e) => setDiscoverQuery(e.target.value)}
              />
              {publicCommunities.length === 0 ? (
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                  No public communities match your search.
                </p>
              ) : (
                publicCommunities.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 border-t pt-2" style={{ borderColor: "var(--glass-border)" }}>
                    <div>
                      <p className="text-sm font-semibold">{c.name}</p>
                      <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {c.memberCount} members · {c.category}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      onClick={async () => {
                        if (!session) return;
                        await apiRequest(`/api/v1/communities/${c.id}/join`, {
                          method: "POST",
                          token: session.access_token,
                        });
                        toast.success(`Joined ${c.name}!`);
                        void loadAll();
                      }}
                    >
                      Join
                    </Button>
                  </div>
                ))
              )}
            </GlassPanel>
          )}

          {tab === "invite" && (
            <GlassPanel className="p-4 space-y-3">
              <h2 className="text-sm font-semibold">Join via Invitation Token</h2>
              <Input
                placeholder="Paste invitation token..."
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
              />
              <Button size="sm" onClick={() => void handleJoinByInvite()}>Join Group</Button>
            </GlassPanel>
          )}
        </div>

        {/* Right Detail Panel */}
        <div className="lg:col-span-7 space-y-4">
          {selectedGroup && (
            <GlassPanel className="p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-lg font-bold">{selectedGroup.name}</h2>
                  <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                    Honest E2EE status: Transport encrypted; group MLS (RFC 9420) key epoch #{selectedGroup.keyEpoch} tracking ready.
                  </p>
                </div>
                <Link
                  href={`/chats?c=${selectedGroup.conversationId}`}
                  className="glass-panel glass-interactive inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold"
                >
                  <MessageSquare className="h-4 w-4" /> Open Unified Chat
                </Link>
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase mb-2 flex items-center gap-1.5" style={{ color: "var(--text-muted)" }}>
                  <Shield className="h-3.5 w-3.5" /> Members ({members.length})
                </h3>
                <div className="space-y-1 text-xs">
                  {members.map((m) => (
                    <div key={m.userId} className="flex items-center justify-between rounded-lg px-2.5 py-1.5" style={{ background: "var(--input-bg)" }}>
                      <span>{m.displayName} (@{m.username})</span>
                      <span className="font-semibold uppercase text-[10px]" style={{ color: "var(--accent-400)" }}>{m.role}</span>
                    </div>
                  ))}
                </div>
              </div>

              {(selectedGroup.myRole === "owner" || selectedGroup.myRole === "admin") && (
                <div className="space-y-2 border-t pt-3" style={{ borderColor: "var(--glass-border)" }}>
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase" style={{ color: "var(--text-muted)" }}>
                      Invitations ({invites.length})
                    </h3>
                    <Button size="sm" onClick={() => void handleCreateInvite()}>Generate Token</Button>
                  </div>
                  {latestInviteToken && (
                    <div className="rounded-xl border p-2.5 text-xs font-mono break-all" style={{ borderColor: "var(--accent-500)", background: "var(--input-bg)" }}>
                      Share once: {latestInviteToken}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2 border-t pt-3" style={{ borderColor: "var(--glass-border)" }}>
                <h3 className="text-xs font-semibold uppercase flex items-center gap-1.5" style={{ color: "var(--text-muted)" }}>
                  <BarChart3 className="h-3.5 w-3.5" /> Polls ({polls.length})
                </h3>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Input placeholder="Question" value={pollQuestion} onChange={(e) => setPollQuestion(e.target.value)} />
                  <Input placeholder="Option 1" value={pollOpt1} onChange={(e) => setPollOpt1(e.target.value)} />
                  <Input placeholder="Option 2" value={pollOpt2} onChange={(e) => setPollOpt2(e.target.value)} />
                </div>
                <Button size="sm" variant="glass" onClick={() => void handleCreatePoll()}>Create Poll</Button>
                {polls.map((p) => (
                  <div key={p.id} className="rounded-xl border p-3 space-y-1.5 text-xs" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                    <p className="font-semibold">{p.question}</p>
                    {p.options.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => void handleVote(p.id, o.id)}
                        className="flex w-full cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                        style={{ borderColor: o.votedByMe ? "var(--accent-500)" : "var(--glass-border)" }}
                      >
                        <span>{o.text}</span>
                        <span>{o.voteCount} vote(s)</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>

              <div className="space-y-2 border-t pt-3" style={{ borderColor: "var(--glass-border)" }}>
                <h3 className="text-xs font-semibold uppercase flex items-center gap-1.5" style={{ color: "var(--text-muted)" }}>
                  <Calendar className="h-3.5 w-3.5" /> Events ({events.length})
                </h3>
                <div className="flex gap-2">
                  <Input placeholder="New event title..." value={eventTitle} onChange={(e) => setEventTitle(e.target.value)} />
                  <Button size="sm" variant="glass" onClick={() => void handleCreateEvent()}>Schedule</Button>
                </div>
                {events.map((ev) => (
                  <div key={ev.id} className="rounded-xl border p-3 text-xs flex items-center justify-between" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                    <div>
                      <p className="font-semibold">{ev.title}</p>
                      <p style={{ color: "var(--text-muted)" }}>{new Date(ev.startsAt).toLocaleString()} · Going: {ev.counts.going}</p>
                    </div>
                    <Button
                      size="sm"
                      variant={ev.myRsvp === "going" ? "primary" : "glass"}
                      onClick={async () => {
                        if (!session) return;
                        await apiRequest(`/api/v1/groups/events/${ev.id}/rsvp`, {
                          method: "POST",
                          token: session.access_token,
                          body: { status: "going" },
                        });
                        void openGroupPanel(selectedGroup);
                      }}
                    >
                      Going
                    </Button>
                  </div>
                ))}
              </div>
            </GlassPanel>
          )}

          {selectedComm && (
            <GlassPanel className="p-5 space-y-4">
              <h2 className="font-display text-lg font-bold">{selectedComm.name} · Channels</h2>
              <div className="space-y-2">
                {channels.map((ch) => (
                  <Link
                    key={ch.id}
                    href={`/chats?c=${ch.conversationId}`}
                    className="glass-panel glass-interactive flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm"
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <Hash className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
                      {ch.name}
                    </span>
                    <span className="text-[11px] uppercase" style={{ color: "var(--text-muted)" }}>
                      {ch.channelType}
                    </span>
                  </Link>
                ))}
              </div>
              {(selectedComm.myRole === "owner" || selectedComm.myRole === "admin") && (
                <div className="flex gap-2 border-t pt-3" style={{ borderColor: "var(--glass-border)" }}>
                  <Input
                    placeholder="New topic channel name..."
                    value={newChannelName}
                    onChange={(e) => setNewChannelName(e.target.value)}
                  />
                  <Button size="sm" onClick={() => void handleCreateChannel()}>Add Channel</Button>
                </div>
              )}
            </GlassPanel>
          )}

          {!selectedGroup && !selectedComm && (
            <GlassPanel className="p-8 text-center text-sm" style={{ color: "var(--text-muted)" }}>
              Select a group to manage members, invitations, polls & events, or select a community to open its channels.
            </GlassPanel>
          )}
        </div>
      </div>
    </div>
  );
}
