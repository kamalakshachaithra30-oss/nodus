import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { AlertCircle, Check, CheckCheck, Clock, RefreshCw } from "lucide-react-native";
import type { MessageRecord } from "@nodus/shared-types";

export function DeliveryTicks({
  status,
  color = "rgba(255,255,255,0.85)",
  readColor = "#38bdf8",
}: {
  status: MessageRecord["deliveryStatus"];
  color?: string;
  readColor?: string;
}) {
  switch (status) {
    case "saving_local":
    case "saved_local":
    case "waiting_connection":
    case "waiting_nearby":
    case "pending":
      return <Clock size={12} color="#f59e0b" />;
    case "syncing":
    case "sending":
    case "sending_direct":
    case "establishing_direct":
      return <RefreshCw size={12} color={color} />;
    case "accepted_nearby":
    case "waiting_server_sync":
      return (
        <View style={styles.row}>
          <Check size={13} color={readColor} />
          <Text style={[styles.micro, { color: readColor }]}>Nearby</Text>
        </View>
      );
    case "server_stored":
    case "server_synced":
      return <Check size={13} color={color} />;
    case "delivered":
      return <CheckCheck size={13} color={color} />;
    case "read":
      return <CheckCheck size={13} color={readColor} />;
    case "failed":
      return <AlertCircle size={13} color="#ef4444" />;
  }
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 2 },
  micro: { fontSize: 9, fontWeight: "600" },
});
