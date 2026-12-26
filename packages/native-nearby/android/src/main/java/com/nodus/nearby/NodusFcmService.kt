package com.nodus.nearby

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Native FirebaseMessagingService handling high-priority DATA-ONLY FCM payloads
 * even when Nodus is backgrounded, killed, or the screen is locked.
 *
 *  - `type=call_invite`: Telecom ConnectionService + full-screen lock-screen UI + Answer/Decline.
 *  - `type=call_cancelled`: Stops ringtone & dismisses ringing notification across devices.
 *  - `type=call_missed`: Dismisses ringing notification & posts Missed Call alert.
 *  - `type=message`: Zero-wake `/delivered` ACK, dedup, privacy redaction, channel routing
 *    (`nodus_messages` / `nodus_groups`), grouped inbox summary, inline Reply & Mark as Read.
 */
class NodusFcmService : FirebaseMessagingService() {

  companion object {
    const val CHANNEL_MESSAGES = "nodus_messages"
    const val CHANNEL_GROUPS = "nodus_groups"
    const val CHANNEL_CALLS = "nodus_calls"
    const val CHANNEL_UPDATES = "nodus_updates"
  }

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    NodusNativePrefs.postPushTokenAsync(applicationContext, token)
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    if (data.isEmpty()) return

    ensureChannels(applicationContext)

    when (data["type"]) {
      "call_invite" -> handleIncomingCall(data)
      "call_cancelled" -> handleCallCancelled(data)
      "call_missed" -> handleMissedCall(data)
      "message" -> handleIncomingMessage(data)
      "app_update" -> handleAppUpdate(data)
    }
  }

  private fun handleCallCancelled(data: Map<String, String>) {
    val callId = data["callId"] ?: return
    NodusCallAudio.stopRingtone()
    NodusCallConnectionService.disconnectCall(callId)
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.cancel(NodusCallActionReceiver.callNotificationId(callId))
  }

  private fun isGenericCallLabel(value: String): Boolean {
    val trimmed = value.trim()
    return trimmed.isEmpty() ||
      trimmed.equals("Incoming voice call", ignoreCase = true) ||
      trimmed.equals("Incoming video call", ignoreCase = true) ||
      trimmed.equals("Incoming call", ignoreCase = true) ||
      trimmed.equals("Missed voice call", ignoreCase = true) ||
      trimmed.equals("Missed video call", ignoreCase = true) ||
      trimmed.equals("Missed call", ignoreCase = true) ||
      trimmed.equals("Caller", ignoreCase = true)
  }

  private fun resolveCallerName(data: Map<String, String>): String {
    data["callerName"]?.trim()?.takeIf { !isGenericCallLabel(it) }?.let { return it }
    data["body"]?.trim()?.removePrefix("From ")?.trim()?.takeIf { !isGenericCallLabel(it) }?.let { return it }
    data["title"]?.trim()?.takeIf { !isGenericCallLabel(it) }?.let { return it }
    return "Nodus Contact"
  }

  private fun handleMissedCall(data: Map<String, String>) {
    val callId = data["callId"] ?: return
    val callerName = resolveCallerName(data)
    val mediaKind = data["mediaKind"] ?: "audio"

    // Clean up any active ringing notification first (always safe & idempotent)
    NodusCallAudio.stopRingtone()
    NodusCallConnectionService.disconnectCall(callId)
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.cancel(NodusCallActionReceiver.callNotificationId(callId))

    // Atomically deduplicate missed call alert across FCM retries, timer/hangup races, and JS Socket.IO
    if (!NodusNativePrefs.claimMessageNotificationId(applicationContext, "call_missed:$callId")) {
      return
    }

    val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse("nodus://calls")).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pi = PendingIntent.getActivity(
      applicationContext,
      ("missed:$callId").hashCode(),
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val kindLabel = if (mediaKind == "video") "Missed video call" else "Missed voice call"
    val notif = NotificationCompat.Builder(applicationContext, CHANNEL_CALLS)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(kindLabel)
      .setContentText("From $callerName")
      .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(pi)
      .build()
    nm.notify(("missed:$callId").hashCode(), notif)
  }

  private fun handleIncomingCall(data: Map<String, String>) {
    val callId = data["callId"] ?: return
    val callerName = resolveCallerName(data)
    val mediaKind = data["mediaKind"] ?: "audio"

    // Atomically deduplicate incoming call alert & ringtone across FCM retries and JS Socket.IO
    if (!NodusNativePrefs.claimMessageNotificationId(applicationContext, "call_invite:$callId")) {
      return
    }

    // 1. Register with Android Telecom ConnectionService
    NodusCallConnectionService.addIncomingCall(applicationContext, callId, callerName, mediaKind)

    // 2. Start ringtone & vibration respecting device ringer mode
    NodusCallAudio.startIncomingRingtone(applicationContext)

    // 3. Build full-screen lock-screen Intent + Answer / Decline PendingIntents
    val fullScreenIntent = Intent(applicationContext, NodusIncomingCallActivity::class.java).apply {
      putExtra("callId", callId)
      putExtra("callerName", callerName)
      putExtra("mediaKind", mediaKind)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val fullScreenPendingIntent = PendingIntent.getActivity(
      applicationContext,
      ("fs:$callId").hashCode(),
      fullScreenIntent,
      piFlags
    )

    val answerIntent = Intent(applicationContext, NodusCallActionReceiver::class.java).apply {
      action = NodusCallActionReceiver.ACTION_ANSWER
      putExtra(NodusCallActionReceiver.EXTRA_CALL_ID, callId)
      putExtra(NodusCallActionReceiver.EXTRA_MEDIA_KIND, mediaKind)
    }
    val answerPendingIntent = PendingIntent.getBroadcast(
      applicationContext,
      ("ans:$callId").hashCode(),
      answerIntent,
      piFlags
    )

    val declineIntent = Intent(applicationContext, NodusCallActionReceiver::class.java).apply {
      action = NodusCallActionReceiver.ACTION_DECLINE
      putExtra(NodusCallActionReceiver.EXTRA_CALL_ID, callId)
    }
    val declinePendingIntent = PendingIntent.getBroadcast(
      applicationContext,
      ("dec:$callId").hashCode(),
      declineIntent,
      piFlags
    )

    val kindLabel = if (mediaKind == "video") "Incoming video call" else "Incoming voice call"
    val notification = NotificationCompat.Builder(applicationContext, CHANNEL_CALLS)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(callerName)
      .setContentText(kindLabel)
      .setSubText("Nodus")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOnlyAlertOnce(true)
      .setOngoing(true)
      .setAutoCancel(false)
      .setTimeoutAfter(45_000L)
      .setContentIntent(fullScreenPendingIntent)
      .setFullScreenIntent(fullScreenPendingIntent, true)
      .addAction(0, "Decline", declinePendingIntent)
      .addAction(0, "Answer", answerPendingIntent)
      .build()

    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(NodusCallActionReceiver.callNotificationId(callId), notification)
  }

  private fun handleIncomingMessage(data: Map<String, String>) {
    val messageId = data["messageId"] ?: ""
    val conversationId = data["conversationId"] ?: "general"
    val rawTitle = data["title"] ?: "New message"
    val rawBody = data["body"] ?: "New message"
    val isGroup = data["isGroup"] == "1" || data["channelId"] == CHANNEL_GROUPS
    val prefs = NodusNativePrefs.getNotificationPrefs(applicationContext)

    // 1. Always send genuine zero-wake delivery ACK to backend even if suppressed or JS is dead!
    if (messageId.isNotBlank()) {
      NodusNativePrefs.postDeliveredAckAsync(applicationContext, messageId)
    }

    // 2. Respect group notifications toggle
    if (isGroup && !prefs.groupNotificationsEnabled) {
      return
    }

    // 3. Deduplicate notification display by stable messageId
    if (messageId.isNotBlank() && !NodusNativePrefs.claimMessageNotificationId(applicationContext, messageId)) {
      return
    }

    // 4. Suppress system notification ONLY when the app is actively in the foreground
    // AND the user is viewing this exact conversation (never suppress in background/closed).
    if (
      NodusNativePrefs.isAppInForeground(applicationContext) &&
      NodusNativePrefs.getActiveConversationId(applicationContext) == conversationId
    ) {
      return
    }

    // 5. Apply user notification privacy controls
    val displayTitle = if (prefs.senderNameOnly && !prefs.showPreviews) rawTitle else rawTitle
    val displayBody = when {
      !prefs.showPreviews -> "New message"
      prefs.senderNameOnly -> "New message"
      else -> rawBody
    }
    val channelId = if (isGroup) CHANNEL_GROUPS else CHANNEL_MESSAGES
    val notifId = if (messageId.isNotBlank()) ("msg:$messageId").hashCode() else System.currentTimeMillis().toInt()
    val summaryId = ("summary:$conversationId").hashCode()
    val groupKey = "nodus_conv_$conversationId"
    val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

    val deepLink = Uri.parse(
      "nodus://chat/${Uri.encode(conversationId)}?title=${Uri.encode(rawTitle)}"
    )
    val openIntent = Intent(Intent.ACTION_VIEW, deepLink).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val openPendingIntent = PendingIntent.getActivity(
      applicationContext,
      ("msg:$conversationId").hashCode(),
      openIntent,
      piFlags
    )

    // Inline RemoteInput Reply action (requires MUTABLE PendingIntent on Android 12+)
    val replyFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    val replyIntent = Intent(applicationContext, NodusMessageActionReceiver::class.java).apply {
      action = NodusMessageActionReceiver.ACTION_REPLY
      putExtra(NodusMessageActionReceiver.EXTRA_CONVERSATION_ID, conversationId)
      putExtra(NodusMessageActionReceiver.EXTRA_NOTIF_ID, notifId)
      putExtra(NodusMessageActionReceiver.EXTRA_TITLE, rawTitle)
      putExtra(NodusMessageActionReceiver.EXTRA_CHANNEL_ID, channelId)
    }
    val replyPendingIntent = PendingIntent.getBroadcast(
      applicationContext,
      ("reply:$conversationId").hashCode(),
      replyIntent,
      replyFlags
    )
    val remoteInput = RemoteInput.Builder(NodusMessageActionReceiver.KEY_REPLY_TEXT)
      .setLabel("Reply")
      .build()
    val replyAction = NotificationCompat.Action.Builder(0, "Reply", replyPendingIntent)
      .addRemoteInput(remoteInput)
      .setAllowGeneratedReplies(true)
      .build()

    val markReadIntent = Intent(applicationContext, NodusMessageActionReceiver::class.java).apply {
      action = NodusMessageActionReceiver.ACTION_MARK_READ
      putExtra(NodusMessageActionReceiver.EXTRA_CONVERSATION_ID, conversationId)
      putExtra(NodusMessageActionReceiver.EXTRA_NOTIF_ID, notifId)
    }
    val markReadPendingIntent = PendingIntent.getBroadcast(
      applicationContext,
      ("read:$conversationId").hashCode(),
      markReadIntent,
      piFlags
    )

    val dismissIntent = Intent(applicationContext, NodusMessageActionReceiver::class.java).apply {
      action = NodusMessageActionReceiver.ACTION_DISMISS
      putExtra(NodusMessageActionReceiver.EXTRA_CONVERSATION_ID, conversationId)
    }
    val dismissPendingIntent = PendingIntent.getBroadcast(
      applicationContext,
      ("dismiss:$conversationId").hashCode(),
      dismissIntent,
      piFlags
    )

    val builder = NotificationCompat.Builder(applicationContext, channelId)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(displayTitle)
      .setContentText(displayBody)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setGroup(groupKey)
      .setContentIntent(openPendingIntent)
      .setDeleteIntent(dismissPendingIntent)
      .addAction(replyAction)
      .addAction(0, "Mark as Read", markReadPendingIntent)

    if (!prefs.soundEnabled) builder.setSound(null)
    if (!prefs.vibrationEnabled) builder.setVibrate(longArrayOf(0L))

    if (prefs.hideLockScreenContent) {
      val publicVersion = NotificationCompat.Builder(applicationContext, channelId)
        .setSmallIcon(applicationInfo.icon)
        .setContentTitle("Nodus")
        .setContentText("New message")
        .build()
      builder.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(publicVersion)
    } else {
      builder.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
    }

    val trackedCount = NodusNativePrefs.trackConversationNotificationId(applicationContext, conversationId, notifId)
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(notifId, builder.build())

    // Only emit a silent group summary when 2+ notifications exist for this conversation
    // so a single message NEVER produces two cards or a double buzz/chime!
    if (trackedCount >= 2) {
      val summaryNotif = NotificationCompat.Builder(applicationContext, channelId)
        .setSmallIcon(applicationInfo.icon)
        .setContentTitle(displayTitle)
        .setContentText("$trackedCount new messages")
        .setStyle(NotificationCompat.InboxStyle().addLine(displayBody).setSummaryText(displayTitle))
        .setGroup(groupKey)
        .setGroupSummary(true)
        .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
        .setOnlyAlertOnce(true)
        .setAutoCancel(true)
        .setContentIntent(openPendingIntent)
        .setDeleteIntent(dismissPendingIntent)
        .setVisibility(
          if (prefs.hideLockScreenContent) NotificationCompat.VISIBILITY_PRIVATE
          else NotificationCompat.VISIBILITY_PUBLIC
        )
        .build()
      nm.notify(summaryId, summaryNotif)
    }
  }

  private fun handleAppUpdate(data: Map<String, String>) {
    val title = data["title"] ?: "Nodus Update Available"
    val body = data["body"] ?: "Tap to download and install the latest version."
    val openIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    } ?: return
    val pi = PendingIntent.getActivity(
      applicationContext,
      "nodus_app_update".hashCode(),
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    // Deduplicate app_update notification by versionCode using a stable notification ID
    val versionTag = data["tag"] ?: data["versionCode"]?.let { "app_update:$it" } ?: "nodus_app_update"
    val notifId = versionTag.hashCode()
    val notif = NotificationCompat.Builder(applicationContext, CHANNEL_UPDATES)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(pi)
      .build()
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(notifId, notif)
  }

  private fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val msgCh = NotificationChannel(CHANNEL_MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true)
    }
    val groupCh = NotificationChannel(CHANNEL_GROUPS, "Group Messages", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true)
    }
    val callCh = NotificationChannel(CHANNEL_CALLS, "Voice & Video Calls", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    val updCh = NotificationChannel(CHANNEL_UPDATES, "App Updates", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true)
    }
    nm.createNotificationChannel(msgCh)
    nm.createNotificationChannel(groupCh)
    nm.createNotificationChannel(callCh)
    nm.createNotificationChannel(updCh)
  }
}
