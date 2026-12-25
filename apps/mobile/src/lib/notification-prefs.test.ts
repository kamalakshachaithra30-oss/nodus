import { describe, expect, it, vi } from "vitest";

vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

import { formatNotificationPreview } from "./notification-prefs";

describe("notification-prefs", () => {
  it("shows full message preview when previews are enabled", () => {
    expect(
      formatNotificationPreview(
        { title: "Alice", body: "Meet at 5pm" },
        { showPreviews: true, senderNameOnly: false }
      )
    ).toEqual({ title: "Alice", body: "Meet at 5pm" });
  });

  it("hides message content when showPreviews is false", () => {
    expect(
      formatNotificationPreview(
        { title: "Alice", body: "Secret OTP 1234" },
        { showPreviews: false, senderNameOnly: false }
      )
    ).toEqual({ title: "Alice", body: "New message" });
  });

  it("shows sender name only when senderNameOnly is true", () => {
    expect(
      formatNotificationPreview(
        { title: "College Squad", body: "Bob: check notes" },
        { showPreviews: true, senderNameOnly: true }
      )
    ).toEqual({ title: "College Squad", body: "New message" });
  });
});
