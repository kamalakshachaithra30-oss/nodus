package com.nodus.nearby

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

/**
 * Lightweight private SharedPreferences bridge allowing `NodusFcmService` and
 * `NodusCallActionReceiver` to deduplicate notifications and send genuine
 * `/api/v1/messages/delivered` or `/api/v1/calls/:id/decline` HTTP calls even
 * when the React Native JS runtime is suspended or killed.
 *
 * Security note: Uses MODE_PRIVATE app-sandbox storage. Access token is cleared
 * immediately on sign-out.
 */
object NodusNativePrefs {
  private const val PREFS_NAME = "nodus_native_bridge_v1"
  private const val KEY_API_URL = "api_url"
  private const val KEY_ACCESS_TOKEN = "access_token"
  private const val KEY_DEVICE_ID = "device_id"
  private const val KEY_NOTIFIED_IDS = "notified_msg_ids"
  private const val MAX_NOTIFIED_IDS = 300

  private fun prefs(context: Context) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun saveAuthSession(context: Context, apiUrl: String, accessToken: String, deviceId: String) {
    prefs(context).edit()
      .putString(KEY_API_URL, apiUrl.trimEnd('/'))
      .putString(KEY_ACCESS_TOKEN, accessToken)
      .putString(KEY_DEVICE_ID, deviceId)
      .apply()
  }

  fun clearAuthSession(context: Context) {
    prefs(context).edit()
      .remove(KEY_ACCESS_TOKEN)
      .remove(KEY_DEVICE_ID)
      .apply()
  }

  fun getApiUrl(context: Context): String? = prefs(context).getString(KEY_API_URL, null)
  fun getAccessToken(context: Context): String? = prefs(context).getString(KEY_ACCESS_TOKEN, null)
  fun getDeviceId(context: Context): String? = prefs(context).getString(KEY_DEVICE_ID, null)

  /**
   * Returns `true` if this is the first time `messageId` is seen natively,
   * and records it durably to prevent duplicate notifications.
   */
  @Synchronized
  fun claimMessageNotificationId(context: Context, messageId: String): Boolean {
    if (messageId.isBlank()) return true
    val sp = prefs(context)
    val raw = sp.getString(KEY_NOTIFIED_IDS, "[]") ?: "[]"
    val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
    val list = mutableListOf<String>()
    for (i in 0 until arr.length()) {
      val item = arr.optString(i)
      if (item == messageId) return false
      if (item.isNotBlank()) list.add(item)
    }
    list.add(messageId)
    while (list.size > MAX_NOTIFIED_IDS) list.removeAt(0)
    val next = JSONArray()
    list.forEach { next.put(it) }
    sp.edit().putString(KEY_NOTIFIED_IDS, next.toString()).apply()
    return true
  }

  /**
   * Sends a genuine recipient-device delivery ACK (`POST /api/v1/messages/delivered`)
   * directly from native Kotlin on a background thread.
   */
  fun postDeliveredAckAsync(context: Context, messageId: String) {
    val apiUrl = getApiUrl(context) ?: return
    val token = getAccessToken(context) ?: return
    val deviceId = getDeviceId(context)
    if (messageId.isBlank()) return

    Thread {
      runCatching {
        val url = URL("$apiUrl/api/v1/messages/delivered")
        val conn = (url.openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 10_000
          readTimeout = 10_000
          doOutput = true
          setRequestProperty("Authorization", "Bearer $token")
          setRequestProperty("Content-Type", "application/json")
          setRequestProperty("Accept", "application/json")
          if (!deviceId.isNullOrBlank()) {
            setRequestProperty("X-Device-Id", deviceId)
          }
        }
        val body = JSONObject().apply {
          put("messageIds", JSONArray().put(messageId))
          put("transport", "cloud")
        }.toString()
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
        conn.responseCode // Force request execution
        conn.disconnect()
      }
    }.start()
  }

  /**
   * Declines an incoming call directly from native Kotlin (`POST /api/v1/calls/:id/decline`)
   * so callers see Declined immediately even when the React Native UI isn't launched.
   */
  fun postCallDeclineAsync(context: Context, callId: String) {
    val apiUrl = getApiUrl(context) ?: return
    val token = getAccessToken(context) ?: return
    val deviceId = getDeviceId(context)
    if (callId.isBlank()) return

    Thread {
      runCatching {
        val url = URL("$apiUrl/api/v1/calls/$callId/decline")
        val conn = (url.openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 10_000
          readTimeout = 10_000
          doOutput = true
          setRequestProperty("Authorization", "Bearer $token")
          setRequestProperty("Content-Type", "application/json")
          setRequestProperty("Accept", "application/json")
          if (!deviceId.isNullOrBlank()) {
            setRequestProperty("X-Device-Id", deviceId)
          }
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {
          it.write("""{"reason":"declined_from_native"}""")
        }
        conn.responseCode
        conn.disconnect()
      }
    }.start()
  }
}
