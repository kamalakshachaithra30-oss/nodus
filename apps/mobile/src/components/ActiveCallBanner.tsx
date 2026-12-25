import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { Phone } from "lucide-react-native";
import { useMobileCalls } from "@/context/CallContext";

function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60).toString().padStart(2, "0");
  const s = (sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

/**
 * Persistent return-to-call indicator rendered globally whenever a call is
 * ongoing and the user navigates away from `/call`.
 */
export function ActiveCallBanner() {
  const router = useRouter();
  const pathname = usePathname();
  const { activeCall } = useMobileCalls();

  if (!activeCall || pathname === "/call") return null;

  return (
    <Pressable
      onPress={() => router.push("/call")}
      style={styles.wrap}
      accessibilityRole="button"
      accessibilityLabel="Return to active call"
    >
      <View style={styles.dot} />
      <Phone size={15} color="#fff" />
      <Text style={styles.title} numberOfLines={1}>
        {activeCall.peerName}
      </Text>
      <Text style={styles.meta}>
        {activeCall.status === "Connected" && activeCall.durationSec > 0
          ? fmtDuration(activeCall.durationSec)
          : activeCall.status}
        {" · Tap to return"}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    top: 44,
    left: 14,
    right: 14,
    zIndex: 99,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 999,
    backgroundColor: "#16a34a",
    paddingHorizontal: 14,
    paddingVertical: 10,
    elevation: 10,
    shadowColor: "#000",
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#dcfce7" },
  title: { color: "#fff", fontSize: 13, fontWeight: "800", flex: 1 },
  meta: { color: "#ecfdf5", fontSize: 12, fontWeight: "600" },
});
