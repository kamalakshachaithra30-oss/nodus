package com.nodus.nearby

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/**
 * Lightweight private SharedPreferences bridge allowing `NodusFcmService`,
 * `NodusMessageActionReceiver`, and `NodusCallActionReceiver` to deduplicate
 * notifications, respect privacy settings, queue offline notification replies,
 * refresh rotated FCM tokens, and send genuine backend requests even when the
 * React Native JS runtime is suspended or killed.
 *
 * Security note: Uses MODE_PRIVATE app-sandbox storage. Access token is cleared
 * immediately on sign-out.
 */
object NodusNativePrefs {
  private const val PREFS_NAME = "nodus_native_bridge_v1"
  private const val KEY_API_URL = "api_url"
  private const val KEY_ACCESS_TOKEN = "access_token"
  private const val KEY_DEVICE_ID = "device_id"
  private const val KEY_APP_VERSION = "app_version"
  private const val KEY_ACTIVE_CONV_ID = "active_conversation_id"
  private const val KEY_APP_FOREGROUND = "app_in_foreground"
  private const val KEY_NOTIFIED_IDS = "notified_msg_ids"
  private const val KEY_PENDING_REPLIES = "pending_native_replies"
  private const val KEY_CONV_NOTIF_PREFIX = "conv_notif_ids_"

  // Notification privacy preferences
  private const val KEY_SHOW_PREVIEWS = "notif_show_previews"
  private const val KEY_SENDER_ONLY = "notif_sender_only"
  private const val KEY_HIDE_LOCKSCREEN = "notif_hide_lockscreen"
  private const val KEY_SOUND_ENABLED = "notif_sound_enabled"
  private const val KEY_VIBRATION_ENABLED = "notif_vibration_enabled"
  private const val KEY_GROUPS_ENABLED = "notif_groups_enabled"

  private const val MAX_NOTIFIED_IDS = 300
  private const val MAX_PENDING_REPLIES = 50

  data class NotificationPrivacyPrefs(
    val showPreviews: Boolean = true,
    val senderNameOnly: Boolean = false,
    val hideLockScreenContent: Boolean = true,
    val soundEnabled: Boolean = true,
    val vibrationEnabled: Boolean = true,
    val groupNotificationsEnabled: Boolean = true,
  )

  private fun prefs(context: Context) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun saveAuthSession(context: Context, apiUrl: String, accessToken: String, deviceId: String, appVersion: String = "1.3.5") {
    prefs(context).edit()
      .putString(KEY_API_URL, apiUrl.trimEnd('/'))
      .putString(KEY_ACCESS_TOKEN, accessToken)
      .putString(KEY_DEVICE_ID, deviceId)
      .putString(KEY_APP_VERSION, appVersion)
      .apply()
  }

  fun clearAuthSession(context: Context) {
    prefs(context).edit()
      .remove(KEY_ACCESS_TOKEN)
      .remove(KEY_DEVICE_ID)
      .remove(KEY_ACTIVE_CONV_ID)
      .putBoolean(KEY_APP_FOREGROUND, false)
      .apply()
  }

  fun getApiUrl(context: Context): String? = prefs(context).getString(KEY_API_URL, null)
  fun getAccessToken(context: Context): String? = prefs(context).getString(KEY_ACCESS_TOKEN, null)
  fun getDeviceId(context: Context): String? = prefs(context).getString(KEY_DEVICE_ID, null)

  fun setActiveConversationId(context: Context, conversationId: String?) {
    val editor = prefs(context).edit()
    if (conversationId.isNullOrBlank()) {
      editor.remove(KEY_ACTIVE_CONV_ID)
    } else {
      editor.putString(KEY_ACTIVE_CONV_ID, conversationId)
    }
    editor.apply()
  }

  fun getActiveConversationId(context: Context): String? =
    prefs(context).getString(KEY_ACTIVE_CONV_ID, null)

  fun setAppInForeground(context: Context, inForeground: Boolean) {
    prefs(context).edit().putBoolean(KEY_APP_FOREGROUND, inForeground).apply()
  }

  // Defaults to false so cold/killed process deliveries ALWAYS show notifications.
  fun isAppInForeground(context: Context): Boolean =
    prefs(context).getBoolean(KEY_APP_FOREGROUND, false)

  fun saveNotificationPrefs(
    context: Context,
    showPreviews: Boolean,
    senderNameOnly: Boolean,
    hideLockScreenContent: Boolean,
    soundEnabled: Boolean,
    vibrationEnabled: Boolean,
    groupNotificationsEnabled: Boolean
  ) {
    prefs(context).edit()
      .putBoolean(KEY_SHOW_PREVIEWS, showPreviews)
      .putBoolean(KEY_SENDER_ONLY, senderNameOnly)
      .putBoolean(KEY_HIDE_LOCKSCREEN, hideLockScreenContent)
      .putBoolean(KEY_SOUND_ENABLED, soundEnabled)
      .putBoolean(KEY_VIBRATION_ENABLED, vibrationEnabled)
      .putBoolean(KEY_GROUPS_ENABLED, groupNotificationsEnabled)
      .apply()
  }

  fun getNotificationPrefs(context: Context): NotificationPrivacyPrefs {
    val sp = prefs(context)
    return NotificationPrivacyPrefs(
      showPreviews = sp.getBoolean(KEY_SHOW_PREVIEWS, true),
      senderNameOnly = sp.getBoolean(KEY_SENDER_ONLY, false),
      hideLockScreenContent = sp.getBoolean(KEY_HIDE_LOCKSCREEN, true),
      soundEnabled = sp.getBoolean(KEY_SOUND_ENABLED, true),
      vibrationEnabled = sp.getBoolean(KEY_VIBRATION_ENABLED, true),
      groupNotificationsEnabled = sp.getBoolean(KEY_GROUPS_ENABLED, true),
    )
  }

  @Synchronized
  fun trackConversationNotificationId(context: Context, conversationId: String, notifId: Int): Int {
    val key = "$KEY_CONV_NOTIF_PREFIX$conversationId"
    val sp = prefs(context)
    val raw = sp.getString(key, "[]") ?: "[]"
    val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
    val ids = linkedSetOf<Int>()
    for (i in 0 until arr.length()) ids.add(arr.optInt(i))
    ids.add(notifId)
    val kept = ids.toList().takeLast(50)
    val next = JSONArray()
    kept.forEach { next.put(it) }
    sp.edit().putString(key, next.toString()).apply()
    return kept.size
  }

  @Synchronized
  fun consumeConversationNotificationIds(context: Context, conversationId: String): List<Int> {
    val key = "$KEY_CONV_NOTIF_PREFIX$conversationId"
    val sp = prefs(context)
    val raw = sp.getString(key, "[]") ?: "[]"
    val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
    val ids = mutableListOf<Int>()
    for (i in 0 until arr.length()) ids.add(arr.optInt(i))
    sp.edit().remove(key).apply()
    return ids
  }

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
    // Use commit() inside @Synchronized so back-to-back FCM / JS / retry deliveries
    // see the claimed messageId immediately without an async apply() race window.
    sp.edit().putString(KEY_NOTIFIED_IDS, next.toString()).commit()
    return true
  }

  @Synchronized
  fun enqueuePendingReply(context: Context, conversationId: String, body: String, clientMsgId: String) {
    val sp = prefs(context)
    val raw = sp.getString(KEY_PENDING_REPLIES, "[]") ?: "[]"
    val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
    val list = mutableListOf<JSONObject>()
    for (i in 0 until arr.length()) {
      val obj = arr.optJSONObject(i) ?: continue
      if (obj.optString("clientMsgId") == clientMsgId) return
      list.add(obj)
    }
    list.add(
      JSONObject().apply {
        put("conversationId", conversationId)
        put("body", body)
        put("clientMsgId", clientMsgId)
        put("createdAt", isoNow())
      }
    )
    while (list.size > MAX_PENDING_REPLIES) list.removeAt(0)
    val next = JSONArray()
    list.forEach { next.put(it) }
    sp.edit().putString(KEY_PENDING_REPLIES, next.toString()).apply()
  }

  fun getPendingRepliesJson(context: Context): String =
    prefs(context).getString(KEY_PENDING_REPLIES, "[]") ?: "[]"

  fun clearPendingReplies(context: Context) {
    prefs(context).edit().remove(KEY_PENDING_REPLIES).apply()
  }

  private fun isoNow(): String {
    val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    sdf.timeZone = TimeZone.getTimeZone("UTC")
    return sdf.format(Date())
  }

  private fun openAuthedPost(context: Context, path: String, jsonBody: String): Int {
    val apiUrl = getApiUrl(context) ?: return -1
    val token = getAccessToken(context) ?: return -1
    val deviceId = getDeviceId(context)
    val url = URL("$apiUrl$path")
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
    return try {
      OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(jsonBody) }
      conn.responseCode
    } finally {
      conn.disconnect()
    }
  }

  /**
   * Sends a genuine recipient-device delivery ACK (`POST /api/v1/messages/delivered`)
   * directly from native Kotlin on a background thread.
   */
  fun postDeliveredAckAsync(context: Context, messageId: String) {
    if (messageId.isBlank()) return
    val body = JSONObject().apply {
      put("messageIds", JSONArray().put(messageId))
      put("transport", "cloud")
    }.toString()
    Thread { runCatching { openAuthedPost(context, "/api/v1/messages/delivered", body) } }.start()
  }

  /**
   * Sends an authenticated direct reply from a notification shade RemoteInput.
   * Falls back to `enqueuePendingReply` if offline or the request fails transiently.
   */
  fun postDirectReplyBlocking(context: Context, conversationId: String, replyText: String): Boolean {
    val trimmed = replyText.trim()
    if (conversationId.isBlank() || trimmed.isEmpty()) return false
    val clientMsgId = "nreply_${UUID.randomUUID()}"
    val body = JSONObject().apply {
      put("clientMsgId", clientMsgId)
      put("body", trimmed)
      put("type", "text")
      put("transport", "cloud")
      put("clientCreatedAt", isoNow())
    }.toString()
    val code = runCatching {
      openAuthedPost(context, "/api/v1/conversations/$conversationId/messages", body)
    }.getOrDefault(-1)
    return if (code in 200..299) {
      true
    } else {
      enqueuePendingReply(context, conversationId, trimmed, clientMsgId)
      false
    }
  }

  /**
   * Marks a conversation as read via the authenticated backend endpoint.
   */
  fun postMarkReadAsync(context: Context, conversationId: String) {
    if (conversationId.isBlank()) return
    val body = JSONObject().apply { put("lastReadAt", isoNow()) }.toString()
    Thread { runCatching { openAuthedPost(context, "/api/v1/conversations/$conversationId/read", body) } }.start()
  }

  /**
   * Syncs a rotated FCM token (`FirebaseMessagingService.onNewToken`) directly to the backend.
   */
  fun postPushTokenAsync(context: Context, fcmToken: String) {
    val deviceId = getDeviceId(context) ?: return
    val appVersion = prefs(context).getString(KEY_APP_VERSION, "1.3.5") ?: "1.3.5"
    if (fcmToken.isBlank()) return
    val body = JSONObject().apply {
      put("deviceId", deviceId)
      put("provider", "fcm")
      put("token", fcmToken)
      put("appVersion", appVersion)
    }.toString()
    Thread { runCatching { openAuthedPost(context, "/api/v1/devices/push-token", body) } }.start()
  }

  /**
   * Declines an incoming call directly from native Kotlin (`POST /api/v1/calls/:id/decline`)
   * so callers see Declined immediately even when the React Native UI isn't launched.
   */
  fun postCallDeclineAsync(context: Context, callId: String) {
    if (callId.isBlank()) return
    Thread {
      runCatching {
        openAuthedPost(context, "/api/v1/calls/$callId/decline", """{"reason":"declined_from_native"}""")
      }
    }.start()
  }
}
