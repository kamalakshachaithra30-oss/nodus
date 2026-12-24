import CoreBluetooth
import Foundation

/// Core Bluetooth helper used strictly for:
///   1. Accurate Bluetooth radio state & authorization reporting.
///   2. Optional low-bandwidth anonymous discovery beacons (ND1:I:<hex>).
///
/// NOTE: Large messages and file transfers NEVER run over BLE GATT;
/// they use Network.framework peer-to-peer Wi-Fi (`NWConnection`) or Wi-Fi Aware.
final class NodusBleDiscovery: NSObject, CBCentralManagerDelegate {
  private var central: CBCentralManager?
  private(set) var bluetoothState: String = "unknown"
  private(set) var permissionState: String = "undetermined"
  var onStateChange: (() -> Void)?

  static let nodusServiceUUID = CBUUID(string: "7F2D9E10-4A31-4C0E-9C1B-0D05B0050001")

  func initializeIfNeeded() {
    if central == nil {
      central = CBCentralManager(delegate: self, queue: DispatchQueue(label: "app.nodus.ble"), options: [
        CBCentralManagerOptionShowPowerAlertKey: false,
      ])
    }
    refreshAuthorization()
  }

  func refreshAuthorization() {
    switch CBCentralManager.authorization {
    case .allowedAlways: permissionState = "granted"
    case .denied: permissionState = "denied"
    case .restricted: permissionState = "restricted"
    case .notDetermined: permissionState = "undetermined"
    @unknown default: permissionState = "undetermined"
    }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    refreshAuthorization()
    switch central.state {
    case .poweredOn: bluetoothState = "on"
    case .poweredOff: bluetoothState = "off"
    case .unauthorized: bluetoothState = "unauthorized"
    case .unsupported: bluetoothState = "unsupported"
    default: bluetoothState = "unknown"
    }
    onStateChange?()
  }
}
