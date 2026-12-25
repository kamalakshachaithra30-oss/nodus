import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Image, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Archive, BellOff, Pin, Star, UsersRound } from "lucide-react-native";
import type { ConversationSummary } from "@nodus/shared-types";
import { getCachedAvatarUri } from "@/lib/avatar-cache";
import type { MobileThemeTokens } from "@/lib/theme";
import { DeliveryTicks } from "./DeliveryTicks";
import { GlassCard } from "./GlassCard";

function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 60_000) return "now";
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

interface ConversationRowProps {
  item: ConversationSummary;
  currentUserId: string | null;
  draftText: string | null;
  isTyping: boolean;
  isFavorite: boolean;
  tokens: MobileThemeTokens;
  onOpen: (item: ConversationSummary, name: string) => void;
  onLongPress: (item: ConversationSummary) => void;
  onSwipePin: (item: ConversationSummary) => void;
  onSwipeArchive: (item: ConversationSummary) => void;
}

export const ConversationRow = memo(function ConversationRow({
  item,
  currentUserId,
  draftText,
  isTyping,
  isFavorite,
  tokens,
  onOpen,
  onLongPress,
  onSwipePin,
  onSwipeArchive,
}: ConversationRowProps) {
  const name = item.peer?.displayName ?? item.title ?? "Conversation";
  const isGroup = item.type === "group" || item.type === "channel";
  const isOnline = Boolean(item.peer?.isOnline);
  const isMuted = Boolean(item.mutedUntil && new Date(item.mutedUntil).getTime() > Date.now());
  const remoteAvatar = item.peer?.avatarUrl ?? item.avatarUrl ?? null;
  const [avatarUri, setAvatarUri] = useState<string | null>(remoteAvatar);
  const translateX = useRef(new Animated.Value(0)).current;
  const triggeredRef = useRef<"pin" | "archive" | null>(null);

  useEffect(() => {
    let alive = true;
    if (!remoteAvatar) {
      setAvatarUri(null);
      return;
    }
    void getCachedAvatarUri(remoteAvatar).then((uri) => {
      if (alive) setAvatarUri(uri);
    });
    return () => {
      alive = false;
    };
  }, [remoteAvatar]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) =>
          Math.abs(g.dx) > 16 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderMove: (_e, g) => {
          const clamped = Math.max(-88, Math.min(88, g.dx));
          translateX.setValue(clamped);
          if (clamped >= 62 && triggeredRef.current !== "pin") {
            triggeredRef.current = "pin";
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          } else if (clamped <= -62 && triggeredRef.current !== "archive") {
            triggeredRef.current = "archive";
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          } else if (Math.abs(clamped) < 62) {
            triggeredRef.current = null;
          }
        },
        onPanResponderRelease: (_e, g) => {
          if (g.dx >= 62) {
            onSwipePin(item);
          } else if (g.dx <= -62) {
            onSwipeArchive(item);
          }
          triggeredRef.current = null;
          Animated.spring(translateX, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 5,
          }).start();
        },
        onPanResponderTerminate: () => {
          triggeredRef.current = null;
          Animated.spring(translateX, { toValue: 0, useNativeDriver: true }).start();
        },
      }),
    [item, onSwipePin, onSwipeArchive, translateX]
  );

  const timeLabel = formatShortTimestamp(item.lastMessage?.createdAt ?? item.lastMessageAt);
  const showUnread = item.unreadCount > 0 || item.isMarkedUnread;
  const trimmedDraft = draftText?.trim() ?? "";

  return (
    <View style={styles.swipeWrap}>
      {/* Background swipe hints */}
      <View style={styles.hintsRow} pointerEvents="none">
        <View style={styles.leftHint}>
          <Pin size={16} color={tokens.accent.main} />
          <Text style={[styles.hintLabel, { color: tokens.accent.main }]}>
            {item.isPinned ? "Unpin" : "Pin"}
          </Text>
        </View>
        <View style={styles.rightHint}>
          <Text style={[styles.hintLabel, { color: tokens.warning }]}>
            {item.isArchived ? "Unarchive" : "Archive"}
          </Text>
          <Archive size={16} color={tokens.warning} />
        </View>
      </View>

      <Animated.View
        style={[
          styles.foregroundCard,
          {
            backgroundColor: tokens.isDark ? "#0d1527" : "#ffffff",
            transform: [{ translateX }],
          },
        ]}
        {...panResponder.panHandlers}
      >
        <Pressable
          onPress={() => onOpen(item, name)}
          onLongPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
            onLongPress(item);
          }}
        >
          <GlassCard padding={13}>
            <View style={styles.row}>
              <View style={styles.avatarWrap}>
                <View style={[styles.avatar, { backgroundColor: tokens.accent.soft }]}>
                  {avatarUri ? (
                    <Image source={{ uri: avatarUri }} style={styles.avatarImg} />
                  ) : isGroup ? (
                    <UsersRound size={20} color={tokens.accent.main} />
                  ) : (
                    <Text style={[styles.avatarText, { color: tokens.accent.main }]}>
                      {name.slice(0, 2).toUpperCase()}
                    </Text>
                  )}
                </View>
                {!isGroup && isOnline && (
                  <View
                    style={[
                      styles.onlineDot,
                      { borderColor: tokens.isDark ? "#0d1527" : "#ffffff" },
                    ]}
                  />
                )}
              </View>

              <View style={styles.meta}>
                <View style={styles.topRow}>
                  <View style={styles.nameRow}>
                    <Text
                      style={[styles.convName, { color: tokens.textPrimary }]}
                      numberOfLines={1}
                    >
                      {name}
                    </Text>
                    {isFavorite && <Star size={12} color="#f59e0b" fill="#f59e0b" />}
                    {item.isPinned && <Pin size={12} color={tokens.accent.main} />}
                    {isMuted && <BellOff size={12} color={tokens.textMuted} />}
                  </View>
                  <Text
                    style={[
                      styles.timeLabel,
                      { color: showUnread ? tokens.accent.main : tokens.textMuted },
                    ]}
                  >
                    {timeLabel}
                  </Text>
                </View>

                <View style={styles.bottomRow}>
                  {isTyping ? (
                    <Text
                      style={[
                        styles.preview,
                        { color: tokens.accent.main, fontWeight: "600", flex: 1 },
                      ]}
                    >
                      typing...
                    </Text>
                  ) : trimmedDraft.length > 0 ? (
                    <Text style={[styles.preview, { flex: 1 }]} numberOfLines={1}>
                      <Text style={{ color: "#10b981", fontWeight: "700" }}>Draft: </Text>
                      <Text style={{ color: tokens.textSecondary }}>{trimmedDraft}</Text>
                    </Text>
                  ) : (
                    <View style={[styles.previewRow, { flex: 1 }]}>
                      {item.lastMessage?.senderId === currentUserId &&
                        !item.lastMessage?.deletedForAllAt &&
                        item.lastMessage?.deliveryStatus && (
                          <DeliveryTicks
                            status={item.lastMessage.deliveryStatus}
                            color={tokens.textMuted}
                            readColor={tokens.isDark ? "#38bdf8" : "#0284c7"}
                          />
                        )}
                      <Text
                        style={[styles.preview, { color: tokens.textMuted, flex: 1 }]}
                        numberOfLines={1}
                      >
                        {item.lastMessage?.deletedForAllAt
                          ? "This message was deleted."
                          : item.lastMessage?.body ?? "No messages yet"}
                      </Text>
                    </View>
                  )}

                  {item.unreadCount > 0 ? (
                    <View style={[styles.badge, { backgroundColor: tokens.accent.main }]}>
                      <Text style={styles.badgeText}>
                        {item.unreadCount > 99 ? "99+" : item.unreadCount}
                      </Text>
                    </View>
                  ) : item.isMarkedUnread ? (
                    <View style={[styles.unreadDot, { backgroundColor: tokens.accent.main }]} />
                  ) : null}
                </View>
              </View>
            </View>
          </GlassCard>
        </Pressable>
      </Animated.View>
    </View>
  );
});

const styles = StyleSheet.create({
  swipeWrap: { position: "relative", borderRadius: 16, overflow: "hidden" },
  foregroundCard: { borderRadius: 16 },
  hintsRow: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
  },
  leftHint: { flexDirection: "row", alignItems: "center", gap: 6 },
  rightHint: { flexDirection: "row", alignItems: "center", gap: 6 },
  hintLabel: { fontSize: 12, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatarWrap: {
    width: 46,
    height: 46,
    position: "relative",
  },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarImg: { width: "100%", height: "100%" },
  avatarText: { fontWeight: "700", fontSize: 15 },
  onlineDot: {
    position: "absolute",
    right: -3,
    bottom: -3,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    backgroundColor: "#22c55e",
    borderWidth: 2,
  },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  bottomRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 5, flex: 1 },
  timeLabel: { fontSize: 11, fontWeight: "600" },
  meta: { flex: 1, gap: 4 },
  convName: { fontSize: 15, fontWeight: "700", flexShrink: 1 },
  preview: { fontSize: 13 },
  previewRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  badgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  unreadDot: { width: 11, height: 11, borderRadius: 5.5 },
});
