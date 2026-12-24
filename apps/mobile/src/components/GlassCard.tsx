import React from "react";
import { StyleSheet, View, type ViewProps } from "react-native";
import { BlurView } from "expo-blur";
import { useTheme } from "@/context/ThemeContext";

interface GlassCardProps extends ViewProps {
  strong?: boolean;
  padding?: number;
}

export function GlassCard({ strong = false, padding = 16, style, children, ...rest }: GlassCardProps) {
  const { tokens } = useTheme();
  return (
    <View
      style={[
        styles.outer,
        {
          borderColor: tokens.glassBorder,
          backgroundColor: strong ? tokens.glassStrong : tokens.glassSurface,
        },
        style,
      ]}
      {...rest}
    >
      <BlurView
        intensity={strong ? 40 : 22}
        tint={tokens.isDark ? "dark" : "light"}
        style={[styles.inner, { padding }]}
      >
        {children}
      </BlurView>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    borderRadius: 20,
    borderWidth: 1,
    overflow: "hidden",
  },
  inner: {
    width: "100%",
  },
});
