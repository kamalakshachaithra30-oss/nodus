import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { useTheme } from "@/context/ThemeContext";

/**
 * WhatsApp-style waving three-dot typing bubble displayed inside the chat timeline.
 * Uses native-driver translateY animations so it stays buttery smooth at 60 FPS.
 */
export function TypingDotsBubble() {
  const { tokens } = useTheme();
  const d0 = useRef(new Animated.Value(0)).current;
  const d1 = useRef(new Animated.Value(0)).current;
  const d2 = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const makeWave = (val: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(val, { toValue: -5, duration: 220, useNativeDriver: true }),
          Animated.timing(val, { toValue: 0, duration: 220, useNativeDriver: true }),
          Animated.delay(Math.max(0, 440 - delay)),
        ])
      );

    const a0 = makeWave(d0, 0);
    const a1 = makeWave(d1, 140);
    const a2 = makeWave(d2, 280);
    a0.start();
    a1.start();
    a2.start();
    return () => {
      a0.stop();
      a1.stop();
      a2.stop();
    };
  }, [d0, d1, d2]);

  return (
    <View
      style={[
        styles.bubble,
        {
          backgroundColor: tokens.bubbleIncoming,
          borderColor: tokens.glassBorder,
        },
      ]}
    >
      {[d0, d1, d2].map((anim, i) => (
        <Animated.View
          key={i}
          style={[
            styles.dot,
            {
              backgroundColor: tokens.textSecondary,
              transform: [{ translateY: anim }],
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 18,
    borderBottomLeftRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginHorizontal: 10,
    marginTop: 4,
    marginBottom: 4,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
});
