import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Cloud, Radio, WifiOff } from "lucide-react-native";

export function TransportPill({ mode, label }: { mode: "cloud" | "nearby" | "offline"; label: string }) {
  const color = mode === "nearby" ? "#06b6d4" : mode === "cloud" ? "#3b82f6" : "#f59e0b";
  const Icon = mode === "nearby" ? Radio : mode === "cloud" ? Cloud : WifiOff;
  return (
    <View style={[styles.pill, { borderColor: `${color}66`, backgroundColor: `${color}22` }]}>
      <Icon size={12} color={color} />
      <Text style={[styles.text, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  text: { fontSize: 11, fontWeight: "600" },
});
