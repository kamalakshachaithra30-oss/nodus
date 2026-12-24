import ExpoModulesCore
import Foundation
import Network
import UIKit

/// Nodus iOS Native Nearby Module (Expo Modules API / New Architecture).
///
/// Architecture choice:
///   - Uses **Apple Network.framework** (`NWListener`, `NWBrowser`, `NWConnection`)
///     with `includePeerToPeer = true` over Bonjour `_nodus-nearby._tcp`.
///   - Does **NOT** use deprecated `MultipeerConnectivity`.
///   - Reports Bluetooth radio state via **CoreBluetooth** (`CBCentralManager`).
///   - Checks optional **Wi-Fi Aware** support safely behind `#if canImport(WiFiAware)`.
///   - Stores device ECDSA P-256 identity keys in **Keychain / Secure Enclave**.
///   - Honest background rule: iOS suspends background radio discovery; discovery
///     and advertising run during active foreground sessions only.
public final class NodusNearbyModule: Module {
  private let bonjourType = "_nodus-nearby._tcp"
  private let queue = DispatchQueue(label: "app.nodus.network.nearby", qos: .userInitiated)
  private let bleHelper = NodusBleDiscovery()

  private var listener: NWListener?
  private var browser: NWBrowser?
  private var connections: [String: NWConnection] = [:]
  private var peers: [String: [String: Any?]] = [:]
  private var localNetworkStatus: String = "undetermined"

  public func definition() -> ModuleDefinition {
    Name("NodusNearby")

    Events(
      "onPeerFound",
      "onPeerLost",
      "onConnectionRequested",
      "onConnectionStateChanged",
      "onFrameReceived",
      "onTransferProgress",
      "onRadioStatusChanged",
      "onError"
    )

    OnCreate {
      bleHelper.onStateChange = { [weak self] in
        guard let self else { return }
        self.sendEvent("onRadioStatusChanged", self.buildRadioStatus())
      }
      bleHelper.initializeIfNeeded()
    }

    OnDestroy {
      self.stopAllInternal()
    }

    Function("isAvailable") { true }
    Function("getPlatform") { "ios" }

    AsyncFunction("getRadioStatus") {
      self.buildRadioStatus()
    }

    AsyncFunction("requestRequiredPermissions") { (promise: Promise) in
      self.bleHelper.initializeIfNeeded()
      self.bleHelper.refreshAuthorization()
      promise.resolve(self.buildRadioStatus())
    }

    AsyncFunction("openRadioSettings") { (target: String) in
      DispatchQueue.main.async {
        let urlString = UIApplication.openSettingsURLString
        if let url = URL(string: urlString), UIApplication.shared.canOpenURL(url) {
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
      }
    }

    AsyncFunction("startAdvertising") { (options: [String: Any], promise: Promise) in
      guard let anonymousName = options["anonymousEndpointName"] as? String else {
        promise.reject("VALIDATION_ERROR", "Missing anonymousEndpointName")
        return
      }
      self.stopAdvertisingInternal()

      let params = NWParameters.tcp
      params.includePeerToPeer = true
      let tcpOptions = NWProtocolTCP.Options()
      tcpOptions.enableKeepalive = true
      params.defaultProtocolStack.transportProtocol = tcpOptions

      do {
        let listener = try NWListener(using: params)
        listener.service = NWListener.Service(name: anonymousName, type: self.bonjourType)

        listener.stateUpdateHandler = { [weak self] state in
          guard let self else { return }
          switch state {
          case .ready:
            self.localNetworkStatus = "granted"
            self.sendEvent("onRadioStatusChanged", self.buildRadioStatus())
            promise.resolve(nil)
          case .failed(let error):
            self.sendEvent("onError", ["code": "RADIO_UNAVAILABLE", "message": error.localizedDescription])
            promise.reject("RADIO_UNAVAILABLE", error.localizedDescription)
          case .waiting(let error):
            if "\(error)".contains("PolicyDenied") || "\(error)".contains("-65555") {
              self.localNetworkStatus = "denied"
              self.sendEvent("onError", ["code": "LOCAL_NETWORK_DENIED", "message": "Enable Local Network access in Settings."])
            }
          default:
            break
          }
        }

        listener.newConnectionHandler = { [weak self] conn in
          guard let self else { return }
          let endpointId = "in-\(UUID().uuidString.prefix(12))"
          self.connections[endpointId] = conn
          self.sendEvent("onConnectionRequested", [
            "requestId": endpointId,
            "endpointId": endpointId,
            "endpointName": "ND1:U:pending",
            "authDigits": "----",
            "isIncoming": true,
            "platform": "unknown",
          ])
        }

        listener.start(queue: self.queue)
        self.listener = listener
      } catch {
        promise.reject("RADIO_UNAVAILABLE", error.localizedDescription)
      }
    }

    AsyncFunction("stopAdvertising") {
      self.stopAdvertisingInternal()
      self.sendEvent("onRadioStatusChanged", self.buildRadioStatus())
    }

    AsyncFunction("startDiscovery") { (_: [String: Any], promise: Promise) in
      self.stopDiscoveryInternal()

      let params = NWParameters.tcp
      params.includePeerToPeer = true
      let browser = NWBrowser(
        for: .bonjour(type: self.bonjourType, domain: nil),
        using: params
      )

      browser.stateUpdateHandler = { [weak self] state in
        guard let self else { return }
        switch state {
        case .ready:
          self.localNetworkStatus = "granted"
          promise.resolve(nil)
        case .failed(let error):
          self.sendEvent("onError", ["code": "LOCAL_NETWORK_DENIED", "message": error.localizedDescription])
          promise.reject("LOCAL_NETWORK_DENIED", error.localizedDescription)
        default:
          break
        }
      }

      browser.browseResultsChangedHandler = { [weak self] results, _ in
        guard let self else { return }
        var seenIds = Set<String>()
        for result in results {
          guard case let .service(name, _, _, _) = result.endpoint else { continue }
          let endpointId = "nw-\(name)"
          seenIds.insert(endpointId)
          if self.peers[endpointId] == nil {
            let parsed = self.parseAnonymousName(name)
            let peer: [String: Any?] = [
              "endpointId": endpointId,
              "endpointName": name,
              "platform": parsed.platform,
              "beaconTag": parsed.tag,
              "rssi": nil,
              "medium": "network_framework",
              "connectionState": "discovered",
              "lastSeenAtMs": Date().timeIntervalSince1970 * 1000,
              "verifiedDeviceId": nil,
              "verifiedDeviceName": nil,
              "safetyFingerprint": nil,
            ]
            self.peers[endpointId] = peer
            self.sendEvent("onPeerFound", peer)
          }
        }
        for existingId in Array(self.peers.keys) where existingId.hasPrefix("nw-") && !seenIds.contains(existingId) {
          self.peers.removeValue(forKey: existingId)
          self.sendEvent("onPeerLost", ["endpointId": existingId])
        }
      }

      browser.start(queue: self.queue)
      self.browser = browser
    }

    AsyncFunction("stopDiscovery") {
      self.stopDiscoveryInternal()
    }

    AsyncFunction("requestConnection") { (endpointId: String, _: String, promise: Promise) in
      guard let endpointName = self.peers[endpointId]?["endpointName"] as? String else {
        promise.reject("PEER_NOT_FOUND", "Nearby peer is no longer available.")
        return
      }
      let params = NWParameters.tcp
      params.includePeerToPeer = true
      let conn = NWConnection(
        to: .service(name: endpointName, type: self.bonjourType, domain: "local.", interface: nil),
        using: params
      )
      self.connections[endpointId] = conn
      self.startConnection(endpointId: endpointId, connection: conn)
      promise.resolve(nil)
    }

    AsyncFunction("acceptConnection") { (endpointId: String, promise: Promise) in
      guard let conn = self.connections[endpointId] else {
        promise.reject("PEER_NOT_FOUND", "Connection request not found.")
        return
      }
      self.startConnection(endpointId: endpointId, connection: conn)
      promise.resolve(nil)
    }

    AsyncFunction("rejectConnection") { (endpointId: String, promise: Promise) in
      self.connections.removeValue(forKey: endpointId)?.cancel()
      self.peers[endpointId]?["connectionState"] = "rejected"
      self.sendEvent("onConnectionStateChanged", [
        "endpointId": endpointId,
        "state": "rejected",
        "medium": "network_framework",
      ])
      promise.resolve(nil)
    }

    AsyncFunction("disconnect") { (endpointId: String) in
      self.connections.removeValue(forKey: endpointId)?.cancel()
      self.peers[endpointId]?["connectionState"] = "disconnected"
      self.sendEvent("onConnectionStateChanged", [
        "endpointId": endpointId,
        "state": "disconnected",
        "medium": "network_framework",
      ])
    }

    AsyncFunction("disconnectAll") {
      self.stopAllInternal()
      self.sendEvent("onRadioStatusChanged", self.buildRadioStatus())
    }

    AsyncFunction("sendBytes") { (endpointId: String, payloadBase64: String, promise: Promise) in
      guard let conn = self.connections[endpointId] else {
        promise.reject("CONNECTION_LOST", "Peer connection is not open.")
        return
      }
      guard let data = Data(base64Encoded: payloadBase64) else {
        promise.reject("VALIDATION_ERROR", "Invalid base64 payload.")
        return
      }
      let payloadId = UUID().uuidString
      conn.send(content: data, completion: .contentProcessed { error in
        if let error {
          promise.reject("CONNECTION_LOST", error.localizedDescription)
        } else {
          promise.resolve(["payloadId": payloadId])
        }
      })
    }

    AsyncFunction("sendFile") { (_: String, _: String, _: String, promise: Promise) in
      // File payloads on iOS flow via chunked framed messages over the open NWConnection
      // managed by the shared protocol (`file_meta` + 32 KB `file_chunk` + `file_ack`).
      promise.reject("VALIDATION_ERROR", "Use chunked framed transfer via sendBytes on iOS Network.framework.")
    }

    AsyncFunction("cancelTransfer") { (_: String, promise: Promise) in
      promise.resolve(nil)
    }

    AsyncFunction("getNearbyDevices") {
      Array(self.peers.values)
    }

    AsyncFunction("getConnectionStatus") { (endpointId: String) -> String in
      (self.peers[endpointId]?["connectionState"] as? String) ?? "disconnected"
    }

    AsyncFunction("getOrCreateIdentityKey") { () throws -> [String: Any] in
      let info = try NodusKeychain.shared.getOrCreateIdentityKey()
      return [
        "publicKeySpkiBase64": info.publicKeySpkiBase64,
        "fingerprint": info.fingerprint,
        "hardwareBacked": info.hardwareBacked,
      ]
    }

    AsyncFunction("signChallenge") { (challengeBase64: String) throws -> String in
      try NodusKeychain.shared.signChallenge(challengeBase64: challengeBase64)
    }
  }

  private func startConnection(endpointId: String, connection: NWConnection) {
    connection.stateUpdateHandler = { [weak self] state in
      guard let self else { return }
      switch state {
      case .ready:
        self.peers[endpointId]?["connectionState"] = "connected"
        self.sendEvent("onConnectionStateChanged", [
          "endpointId": endpointId,
          "state": "connected",
          "medium": "network_framework",
        ])
        self.receiveNextFrame(endpointId: endpointId, connection: connection)
      case .failed(let error):
        self.peers[endpointId]?["connectionState"] = "failed"
        self.sendEvent("onConnectionStateChanged", [
          "endpointId": endpointId,
          "state": "failed",
          "medium": "network_framework",
          "error": ["code": "CONNECTION_LOST", "message": error.localizedDescription],
        ])
      case .cancelled:
        self.peers[endpointId]?["connectionState"] = "disconnected"
        self.sendEvent("onConnectionStateChanged", [
          "endpointId": endpointId,
          "state": "disconnected",
          "medium": "network_framework",
        ])
      default:
        break
      }
    }
    connection.start(queue: queue)
  }

  private func receiveNextFrame(endpointId: String, connection: NWConnection) {
    // Read exact 4-byte unsigned big-endian length header first
    connection.receive(minimumIncompleteLength: 4, maximumLength: 4) { [weak self] headerData, _, isComplete, error in
      guard let self else { return }
      if error != nil || isComplete {
        connection.cancel()
        return
      }
      guard let header = headerData, header.count == 4 else {
        connection.cancel()
        return
      }
      let length = header.withUnsafeBytes { $0.load(as: UInt32.self).bigEndian }
      guard length > 0, length <= 256 * 1024 else {
        self.sendEvent("onError", ["code": "TRANSFER_TOO_LARGE", "message": "Rejected oversized nearby frame."])
        connection.cancel()
        return
      }

      connection.receive(minimumIncompleteLength: Int(length), maximumLength: Int(length)) { [weak self] bodyData, _, _, bodyError in
        guard let self else { return }
        if bodyError != nil {
          connection.cancel()
          return
        }
        if let body = bodyData, body.count == Int(length) {
          var combined = Data()
          combined.append(header)
          combined.append(body)
          self.sendEvent("onFrameReceived", [
            "endpointId": endpointId,
            "payloadBase64": combined.base64EncodedString(),
          ])
        }
        self.receiveNextFrame(endpointId: endpointId, connection: connection)
      }
    }
  }

  private func stopAdvertisingInternal() {
    listener?.cancel()
    listener = nil
  }

  private func stopDiscoveryInternal() {
    browser?.cancel()
    browser = nil
  }

  private func stopAllInternal() {
    stopAdvertisingInternal()
    stopDiscoveryInternal()
    for conn in connections.values {
      conn.cancel()
    }
    connections.removeAll()
    peers.removeAll()
  }

  private func parseAnonymousName(_ name: String) -> (platform: String, tag: String?) {
    let parts = name.split(separator: ":")
    guard parts.count == 3, parts[0].hasPrefix("ND") else { return ("unknown", nil) }
    let platform: String
    switch parts[1].uppercased() {
    case "A": platform = "android"
    case "I": platform = "ios"
    case "W": platform = "web"
    default: platform = "unknown"
    }
    return (platform, String(parts[2]).lowercased())
  }

  private func buildRadioStatus() -> [String: Any] {
    var blocking: [String] = []
    if bleHelper.bluetoothState == "off" { blocking.append("BLUETOOTH_DISABLED") }
    if bleHelper.permissionState == "denied" { blocking.append("PERMISSION_DENIED") }
    if localNetworkStatus == "denied" { blocking.append("LOCAL_NETWORK_DENIED") }

    let wifiAware = NodusWiFiAwareBridge.supportState()
    let ready = localNetworkStatus != "denied"
    return [
      "platform": "ios",
      "bluetooth": bleHelper.bluetoothState,
      "wifi": "on",
      "wifiAware": wifiAware,
      "locationService": "not_required",
      "permissions": [
        "bluetoothScan": bleHelper.permissionState,
        "bluetoothAdvertise": bleHelper.permissionState,
        "bluetoothConnect": bleHelper.permissionState,
        "nearbyWifiDevices": "not_required",
        "localNetwork": localNetworkStatus,
        "notifications": "undetermined",
        "location": "not_required",
      ],
      "canAdvertise": ready,
      "canDiscover": ready,
      "foregroundServiceActive": false,
      "blockingReasons": blocking,
    ]
  }
}
