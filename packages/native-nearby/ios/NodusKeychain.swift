import CryptoKit
import Foundation
import Security

/// Manages the device's ECDSA P-256 identity key in iOS Keychain,
/// using Secure Enclave hardware backing when available on physical iOS devices.
final class NodusKeychain {
  static let shared = NodusKeychain()

  private let keyTag = "app.nodus.identity.ecdsa.v1".data(using: .utf8)!

  struct IdentityInfo {
    let publicKeySpkiBase64: String
    let fingerprint: String
    let hardwareBacked: Bool
  }

  func getOrCreateIdentityKey() throws -> IdentityInfo {
    if let existing = try? loadPrivateKey() {
      return try exportInfo(for: existing.key, hardwareBacked: existing.hardwareBacked)
    }

    // Prefer Secure Enclave on physical hardware; gracefully fall back to Keychain P-256 on Simulator.
    if let seKey = try? createSecureEnclaveKey() {
      return try exportInfo(for: seKey, hardwareBacked: true)
    }

    let swKey = try createKeychainSoftwareKey()
    return try exportInfo(for: swKey, hardwareBacked: false)
  }

  func signChallenge(challengeBase64: String) throws -> String {
    guard let data = Data(base64Encoded: challengeBase64) else {
      throw NSError(domain: "NodusKeychain", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid challenge base64."])
    }
    let loaded = try loadPrivateKey()
    var error: Unmanaged<CFError>?
    guard let sig = SecKeyCreateSignature(
      loaded.key,
      .ecdsaSignatureMessageX962SHA256,
      data as CFData,
      &error
    ) as Data? else {
      throw error?.takeRetainedValue() ?? NSError(domain: "NodusKeychain", code: 2, userInfo: [NSLocalizedDescriptionKey: "Signature failed."])
    }
    return sig.base64EncodedString()
  }

  private func loadPrivateKey() throws -> (key: SecKey, hardwareBacked: Bool) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: keyTag,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef as String: true,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let key = item else {
      throw NSError(domain: "NodusKeychain", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Identity key not found."])
    }
    let secKey = key as! SecKey
    let attrs = SecKeyCopyAttributes(secKey) as? [String: Any]
    let tokenId = attrs?[kSecAttrTokenID as String] as? String
    let isHardware = (tokenId == (kSecAttrTokenIDSecureEnclave as String))
    return (secKey, isHardware)
  }

  private func createSecureEnclaveKey() throws -> SecKey {
    var accessError: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(
      kCFAllocatorDefault,
      kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      .privateKeyUsage,
      &accessError
    ) else {
      throw accessError!.takeRetainedValue()
    }

    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: keyTag,
        kSecAttrAccessControl as String: access,
      ],
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw error!.takeRetainedValue()
    }
    return key
  }

  private func createKeychainSoftwareKey() throws -> SecKey {
    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: keyTag,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      ],
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw error!.takeRetainedValue()
    }
    return key
  }

  private func exportInfo(for privateKey: SecKey, hardwareBacked: Bool) throws -> IdentityInfo {
    guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
      throw NSError(domain: "NodusKeychain", code: 3, userInfo: [NSLocalizedDescriptionKey: "Could not derive public key."])
    }
    var error: Unmanaged<CFError>?
    guard let rawPublic = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
      throw error!.takeRetainedValue()
    }
    // Wrap raw ANSI X9.63 uncompressed point (65 bytes) into standard SPKI DER header for P-256
    let spkiHeader = Data([
      0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
      0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ])
    let spki = spkiHeader + rawPublic
    let digest = SHA256.hash(data: spki)
    let hex = digest.map { String(format: "%02X", $0) }.joined().prefix(24)
    var groups: [String] = []
    var idx = hex.startIndex
    while idx < hex.endIndex {
      let next = hex.index(idx, offsetBy: 4, limitedBy: hex.endIndex) ?? hex.endIndex
      groups.append(String(hex[idx..<next]))
      idx = next
    }
    return IdentityInfo(
      publicKeySpkiBase64: spki.base64EncodedString(),
      fingerprint: groups.joined(separator: "-"),
      hardwareBacked: hardwareBacked
    )
  }
}
