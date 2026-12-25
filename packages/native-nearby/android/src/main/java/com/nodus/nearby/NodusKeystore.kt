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
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Manages the device's hardware-backed (where supported):
 *   1. ECDSA P-256 identity key (`nodus_device_identity_ecdsa_v1`)
 *   2. AES-256-GCM symmetric encryption key (`nodus_local_aes_gcm_v1`)
 *
 * Private and secret keys NEVER leave the Android Keystore boundary.
 */
object NodusKeystore {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "nodus_device_identity_ecdsa_v1"
  private const val AES_KEY_ALIAS = "nodus_local_aes_gcm_v1"
  private const val AES_TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_IV_LENGTH = 12
  private const val GCM_TAG_BITS = 128

  data class IdentityInfo(
    val publicKeySpkiBase64: String,
    val fingerprint: String,
    val hardwareBacked: Boolean,
  )

  private fun getOrCreateAesKey(packageManager: PackageManager?): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = keyStore.getKey(AES_KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing

    val useStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      packageManager?.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE) == true

    val builder = KeyGenParameterSpec.Builder(
      AES_KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setRandomizedEncryptionRequired(true)

    if (useStrongBox) {
      builder.setIsStrongBoxBacked(true)
    }

    val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    return try {
      kg.init(builder.build())
      kg.generateKey()
    } catch (_: Exception) {
      if (useStrongBox) {
        builder.setIsStrongBoxBacked(false)
        kg.init(builder.build())
        kg.generateKey()
      } else {
        throw IllegalStateException("Failed to provision AES-256-GCM key in Android Keystore.")
      }
    }
  }

  /**
   * Encrypts sensitive UTF-8 text with Android Keystore AES-256-GCM.
   * Output format: `v1:<iv_base64>:<ciphertext_and_tag_base64>`
   */
  fun encryptSensitive(packageManager: PackageManager?, plaintext: String): String {
    val key = getOrCreateAesKey(packageManager)
    val cipher = Cipher.getInstance(AES_TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val iv = cipher.iv
    val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
    val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
    val ctB64 = Base64.encodeToString(ct, Base64.NO_WRAP)
    return "v1:$ivB64:$ctB64"
  }

  /**
   * Decrypts a payload produced by `encryptSensitive`. Throws if tampered or wrong key.
   */
  fun decryptSensitive(packageManager: PackageManager?, payload: String): String {
    val parts = payload.split(":")
    if (parts.size != 3 || parts[0] != "v1") {
      throw IllegalArgumentException("Unsupported encrypted payload format.")
    }
    val iv = Base64.decode(parts[1], Base64.NO_WRAP)
    if (iv.size != GCM_IV_LENGTH) {
      throw IllegalArgumentException("Invalid GCM IV length.")
    }
    val ct = Base64.decode(parts[2], Base64.NO_WRAP)
    val key = getOrCreateAesKey(packageManager)
    val cipher = Cipher.getInstance(AES_TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
    return String(cipher.doFinal(ct), Charsets.UTF_8)
  }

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
