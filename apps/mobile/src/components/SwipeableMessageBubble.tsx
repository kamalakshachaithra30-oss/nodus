import React, { memo, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Bookmark, Check, Pin, Reply } from "lucide-react-native";
import type { MessageRecord } from "@nodus/shared-types";
import { splitHighlightSegments } from "@/lib/chat-timeline";
import type { MobileThemeTokens } from "@/lib/theme";
import { DeliveryTicks } from "./DeliveryTicks";

const LONG_MESSAGE_THRESHOLD = 420;

interface SwipeableMessageBubbleProps {
  message: MessageRecord;
  isOwn: boolean;
  isGroup: boolean;
  senderLabel?: string | null;
  isGroupedWithPrev: boolean;
  isGroupedWithNext: boolean;
  isHighlighted: boolean;
  isSelected: boolean;
  selectionMode: boolean;
  searchQuery: string;
  isActiveSearchMatch: boolean;
  tokens: MobileThemeTokens;
  onSwipeReply: (msg: MessageRecord) => void;
  onPress: (msg: MessageRecord) => void;
  onLongPress: (msg: MessageRecord) => void;
  onPressReplyPreview: (replyToId: string) => void;
  onPressReaction: (msgId: string, emoji: string) => void;
}

export const SwipeableMessageBubble = memo(function SwipeableMessageBubble({
  message,
  isOwn,
  isGroup,
  senderLabel,
  isGroupedWithPrev,
  isGroupedWithNext,
  isHighlighted,
  isSelected,
  selectionMode,
  searchQuery,
  isActiveSearchMatch,
  tokens,
  onSwipeReply,
  onPress,
  onLongPress,
  onPressReplyPreview,
  onPressReaction,
}: SwipeableMessageBubbleProps) {
  const isDeleted = Boolean(message.deletedForAllAt);
  const [expanded, setExpanded] = useState(false);
  const translateX = useRef(new Animated.Value(0)).current;
  const triggeredRef = useRef(false);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) =>
          !isDeleted && !selectionMode && g.dx > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4,
        onPanResponderMove: (_e, g) => {
          const dx = Math.max(0, Math.min(72, g.dx));
          translateX.setValue(dx);
          if (dx >= 48 && !triggeredRef.current) {
            triggeredRef.current = true;
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          }
        },
        onPanResponderRelease: (_e, g) => {
          if (g.dx >= 48) {
            onSwipeReply(message);
          }
          triggeredRef.current = false;
          Animated.spring(translateX, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 6,
          }).start();
        },
        onPanResponderTerminate: () => {
          triggeredRef.current = false;
          Animated.spring(translateX, { toValue: 0, useNativeDriver: true }).start();
        },
      }),
    [isDeleted, selectionMode, message, onSwipeReply, translateX]
  );

  const rawBody = isDeleted ? "This message was deleted." : message.body ?? "";
  const isLong = !isDeleted && rawBody.length > LONG_MESSAGE_THRESHOLD;
  const shownText = isLong && !expanded ? `${rawBody.slice(0, LONG_MESSAGE_THRESHOLD)}…` : rawBody;

  const segments = useMemo(
    () => (searchQuery.trim() && !isDeleted ? splitHighlightSegments(shownText, searchQuery) : null),
    [shownText, searchQuery, isDeleted]
  );

  const replyOpacity = translateX.interpolate({
    inputRange: [0, 36, 56],
    outputRange: [0, 0.7, 1],
    extrapolate: "clamp",
  });

  const bubbleRadii = isOwn
    ? {
        borderTopRightRadius: isGroupedWithPrev ? 6 : 18,
        borderBottomRightRadius: isGroupedWithNext ? 6 : 4,
      }
    : {
        borderTopLeftRadius: isGroupedWithPrev ? 6 : 18,
        borderBottomLeftRadius: isGroupedWithNext ? 6 : 4,
      };

  const bgHighlight = isHighlighted
    ? "rgba(56,189,248,0.22)"
    : isSelected
      ? "rgba(59,130,246,0.18)"
      : isActiveSearchMatch
        ? "rgba(250,204,21,0.18)"
        : "transparent";

  return (
    <View
      style={[
        styles.rowOuter,
        {
          marginTop: isGroupedWithPrev ? 2 : 8,
          backgroundColor: bgHighlight,
        },
      ]}
    >
      {selectionMode && (
        <Pressable
          onPress={() => onPress(message)}
          style={[
            styles.selectCheck,
            {
              backgroundColor: isSelected ? tokens.accent.main : "transparent",
              borderColor: isSelected ? tokens.accent.main : tokens.textMuted,
            },
          ]}
        >
          {isSelected && <Check size={12} color="#fff" />}
        </Pressable>
      )}

      <View
        style={[
          styles.msgWrap,
          { alignItems: isOwn ? "flex-end" : "flex-start" },
        ]}
      >
        <Animated.View
          style={[styles.replyIconHint, { opacity: replyOpacity }]}
          pointerEvents="none"
        >
          <Reply size={16} color={tokens.accent.main} />
        </Animated.View>

        <Animated.View
          style={{ transform: [{ translateX }], maxWidth: "84%" }}
          {...panResponder.panHandlers}
        >
          <Pressable
            onPress={() => onPress(message)}
            onLongPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
              onLongPress(message);
            }}
            style={[
              styles.bubble,
              bubbleRadii,
              isOwn
                ? {
                    backgroundColor: isDeleted
                      ? tokens.inputBg
                      : message.deliveryStatus === "failed"
                        ? "#b91c1c"
                        : tokens.accent.main,
                  }
                : {
                    backgroundColor: isDeleted ? tokens.inputBg : tokens.bubbleIncoming,
                    borderColor: tokens.glassBorder,
                    borderWidth: 1,
                  },
            ]}
          >
            {isGroup && !isOwn && !isGroupedWithPrev && senderLabel && !isDeleted && (
              <Text style={[styles.senderLabel, { color: tokens.accent.main }]} numberOfLines={1}>
                {senderLabel}
              </Text>
            )}

            {message.replyPreview && !isDeleted && (
              <Pressable
                onPress={() => onPressReplyPreview(message.replyPreview!.id)}
                style={[
                  styles.replyQuote,
                  {
                    borderLeftColor: isOwn ? "rgba(255,255,255,0.8)" : tokens.accent.main,
                    backgroundColor: isOwn ? "rgba(255,255,255,0.14)" : tokens.inputBg,
                  },
                ]}
              >
                <Text
                  style={[styles.replyAuthor, { color: isOwn ? "#fff" : tokens.accent.main }]}
                  numberOfLines={1}
                >
                  {message.replyPreview.senderName}
                </Text>
                <Text
                  style={[
                    styles.replyText,
                    { color: isOwn ? "rgba(255,255,255,0.85)" : tokens.textSecondary },
                  ]}
                  numberOfLines={1}
                >
                  {message.replyPreview.isDeleted
                    ? "Deleted message"
                    : message.replyPreview.body ?? "Message"}
                </Text>
              </Pressable>
            )}

            <Text
              style={[
                styles.body,
                {
                  color: isDeleted
                    ? tokens.textMuted
                    : isOwn
                      ? "#fff"
                      : tokens.textPrimary,
                  fontStyle: isDeleted ? "italic" : "normal",
                },
              ]}
            >
              {segments
                ? segments.map((seg, idx) =>
                    seg.match ? (
                      <Text key={idx} style={styles.highlightMark}>
                        {seg.text}
                      </Text>
                    ) : (
                      <React.Fragment key={idx}>{seg.text}</React.Fragment>
                    )
                  )
                : shownText}
            </Text>

            {isLong && (
              <Pressable onPress={() => setExpanded((v) => !v)} hitSlop={6}>
                <Text
                  style={[
                    styles.expandLink,
                    { color: isOwn ? "#e0f2fe" : tokens.accent.main },
                  ]}
                >
                  {expanded ? "Show less" : "Read more"}
                </Text>
              </Pressable>
            )}

            <View style={styles.metaRow}>
              {message.isPinned && !isDeleted && (
                <Pin size={10} color={isOwn ? "rgba(255,255,255,0.8)" : tokens.textMuted} />
              )}
              {message.isBookmarked && !isDeleted && (
                <Bookmark
                  size={10}
                  color={isOwn ? "rgba(255,255,255,0.8)" : tokens.accent.main}
                />
              )}
              {message.editedAt && !isDeleted && (
                <Text
                  style={[
                    styles.time,
                    { color: isOwn ? "rgba(255,255,255,0.75)" : tokens.textMuted },
                  ]}
                >
                  edited
                </Text>
              )}
              {message.deliveryStatus === "failed" && (
                <Text style={styles.retryTag}>Tap to retry</Text>
              )}
              <Text
                style={[
                  styles.time,
                  { color: isOwn && !isDeleted ? "rgba(255,255,255,0.75)" : tokens.textMuted },
                ]}
              >
                {new Date(message.clientCreatedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </Text>
              {isOwn && !isDeleted && (
                <DeliveryTicks
                  status={message.deliveryStatus}
                  color="rgba(226,232,240,0.72)"
                  readColor="#38bdf8"
                />
              )}
            </View>
          </Pressable>
        </Animated.View>

        {message.reactions.length > 0 && (
          <View style={styles.reactionRow}>
            {message.reactions.map((r) => (
              <Pressable
                key={r.emoji}
                onPress={() => onPressReaction(message.id, r.emoji)}
                style={[
                  styles.reactionPill,
                  {
                    backgroundColor: r.reactedByMe ? tokens.accent.soft : tokens.glassStrong,
                    borderColor: r.reactedByMe ? tokens.accent.main : tokens.glassBorder,
                  },
                ]}
              >
                <Text style={[styles.reactionText, { color: tokens.textPrimary }]}>
                  {r.emoji} {r.count}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  rowOuter: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 1,
    borderRadius: 10,
  },
  selectCheck: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    marginRight: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  msgWrap: { flex: 1, gap: 3, position: "relative" },
  replyIconHint: {
    position: "absolute",
    left: 2,
    top: "38%",
  },
  bubble: {
    borderRadius: 18,
    paddingHorizontal: 13,
    paddingVertical: 8,
    gap: 3,
  },
  senderLabel: { fontSize: 11, fontWeight: "800", marginBottom: 1 },
  replyQuote: {
    borderLeftWidth: 2.5,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 2,
  },
  replyAuthor: { fontSize: 11, fontWeight: "700" },
  replyText: { fontSize: 12 },
  body: { fontSize: 15, lineHeight: 21 },
  highlightMark: {
    backgroundColor: "#facc15",
    color: "#0f172a",
    fontWeight: "700",
  },
  expandLink: { fontSize: 12, fontWeight: "700", marginTop: 2 },
  metaRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 5,
  },
  retryTag: { fontSize: 10, color: "#fecaca", fontWeight: "700" },
  time: { fontSize: 10 },
  reactionRow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 1 },
  reactionPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  reactionText: { fontSize: 11, fontWeight: "600" },
});
