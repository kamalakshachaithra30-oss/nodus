import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform, Share } from "react-native";

interface NativeClipboardModule {
  copyTextToClipboard?(text: string): Promise<boolean>;
}

let cached: NativeClipboardModule | null | undefined;

function getNativeClipboard(): NativeClipboardModule | null {
  if (Platform.OS !== "android") return null;
  if (cached === undefined) {
    try {
      cached = requireOptionalNativeModule("NodusNearby") as NativeClipboardModule | null;
    } catch {
      cached = null;
    }
  }
  return cached;
}

/**
 * Copies text directly to the Android system clipboard via `ClipboardManager`
 * (inside `@nodus/native-nearby`). Falls back to OS Share sheet outside native Android builds.
 */
export async function copyToClipboard(text: string): Promise<"clipboard" | "shared" | "failed"> {
  if (!text) return "failed";
  const native = getNativeClipboard();
  if (native?.copyTextToClipboard) {
    try {
      await native.copyTextToClipboard(text);
      return "clipboard";
    } catch {
      // Fall through to share sheet
    }
  }
  try {
    await Share.share({ message: text });
    return "shared";
  } catch {
    return "failed";
  }
}
