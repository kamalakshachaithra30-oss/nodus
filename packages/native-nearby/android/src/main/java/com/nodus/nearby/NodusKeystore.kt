package com.nodus.nearby

import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * Manages the device's hardware-backed (where supported) ECDSA P-256 identity key
 * in Android Keystore. Private keys NEVER leave the Keystore boundary.
 */
object NodusKeystore {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "nodus_device_identity_ecdsa_v1"

  data class IdentityInfo(
    val publicKeySpkiBase64: String,
    val fingerprint: String,
    val hardwareBacked: Boolean,
  )

  fun getOrCreateIdentityKey(packageManager: PackageManager?): IdentityInfo {
    val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }

    if (!keyStore.containsAlias(KEY_ALIAS)) {
      val useStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
        packageManager?.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE) == true

      val builder = KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
      )
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setUserAuthenticationRequired(false)

      if (useStrongBox) {
        builder.setIsStrongBoxBacked(true)
      }

      val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
      try {
        kpg.initialize(builder.build())
        kpg.generateKeyPair()
      } catch (_: Exception) {
        // Fallback to standard TEE Keystore if StrongBox rejects key creation on OEM hardware
        if (useStrongBox) {
          builder.setIsStrongBoxBacked(false)
          kpg.initialize(builder.build())
          kpg.generateKeyPair()
        } else {
          throw IllegalStateException("Failed to generate device identity key in Android Keystore.")
        }
      }
    }

    val cert = keyStore.getCertificate(KEY_ALIAS)
      ?: throw IllegalStateException("Missing identity certificate in Android Keystore.")
    val spkiBytes = cert.publicKey.encoded
    val spkiBase64 = Base64.encodeToString(spkiBytes, Base64.NO_WRAP)

    val digest = MessageDigest.getInstance("SHA-256").digest(spkiBytes)
    val hex = digest.joinToString("") { "%02X".format(it) }.take(24)
    val fingerprint = hex.chunked(4).joinToString("-")

    val hardwareBacked = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      (packageManager?.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE) == true ||
        packageManager?.hasSystemFeature(PackageManager.FEATURE_HARDWARE_KEYSTORE) == true)

    return IdentityInfo(
      publicKeySpkiBase64 = spkiBase64,
      fingerprint = fingerprint,
      hardwareBacked = hardwareBacked,
    )
  }

  fun signChallenge(challengeBase64: String): String {
    val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val entry = keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.PrivateKeyEntry
      ?: throw IllegalStateException("Device identity key is not initialized.")
    val challengeBytes = Base64.decode(challengeBase64, Base64.DEFAULT)
    val signature = Signature.getInstance("SHA256withECDSA").apply {
      initSign(entry.privateKey)
      update(challengeBytes)
    }.sign()
    return Base64.encodeToString(signature, Base64.NO_WRAP)
  }
}
