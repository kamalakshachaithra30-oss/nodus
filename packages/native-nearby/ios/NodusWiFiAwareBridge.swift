import Foundation

/// Conditional Wi-Fi Aware adapter.
/// Requires iOS hardware/OS support AND the restricted Apple entitlement:
///   `com.apple.developer.wifi-aware`
///
/// Safely compiles on older Xcode/iOS SDKs where `WiFiAware` framework is absent.
enum NodusWiFiAwareBridge {
  static func supportState() -> String {
    #if canImport(WiFiAware)
      if #available(iOS 26.0, *) {
        // Actual runtime capability depends on hardware AND Apple-issued entitlement.
        return "unknown"
      }
      return "unsupported"
    #else
      return "unsupported"
    #endif
  }
}
