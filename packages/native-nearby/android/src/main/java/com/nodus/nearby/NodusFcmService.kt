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
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Native FirebaseMessagingService handling high-priority DATA-ONLY FCM payloads
 * even when Nodus is backgrounded, killed, or the screen is locked.
 *
 *  - `type=call_invite`:
 *      1. Registers incoming call with Telecom `NodusCallConnectionService`.
 *      2. Starts native ringtone & vibration (respecting ringer mode).
 *      3. Posts a `CATEGORY_CALL` notification with `setFullScreenIntent`
 *         targeting `NodusIncomingCallActivity` + native Answer / Decline actions.
 *  - `type=message`:
 *      1. Deduplicates natively via `NodusNativePrefs.claimMessageNotificationId`.
 *      2. Posts a conversation-grouped notification (`setGroup`) + summary.
 *      3. Sends a genuine zero-wake `POST /api/v1/messages/delivered` ACK from
 *         Kotlin (never a read receipt!).
 */
class NodusFcmService : FirebaseMessagingService() {

  companion object {
    const val CHANNEL_MESSAGES = "nodus_messages"
    const val CHANNEL_CALLS = "nodus_calls"
    const val CHANNEL_UPDATES = "nodus_updates"
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    if (data.isEmpty()) return

    ensureChannels(applicationContext)

    when (data["type"]) {
      "call_invite" -> handleIncomingCall(data)
      "message" -> handleIncomingMessage(data)
      "app_update" -> handleAppUpdate(data)
    }
  }

  private fun handleIncomingCall(data: Map<String, String>) {
    val callId = data["callId"] ?: return
    val callerName = data["title"] ?: "Incoming call"
    val mediaKind = data["mediaKind"] ?: "audio"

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
      .setContentTitle(kindLabel)
      .setContentText(callerName)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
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
    val title = data["title"] ?: "New message"
    val body = data["body"] ?: "New message"

    // 1. Send genuine zero-wake delivery ACK to backend even if JS is dead!
    if (messageId.isNotBlank()) {
      NodusNativePrefs.postDeliveredAckAsync(applicationContext, messageId)
    }

    // 2. Deduplicate notification display by messageId
    if (messageId.isNotBlank() && !NodusNativePrefs.claimMessageNotificationId(applicationContext, messageId)) {
      return
    }

    val deepLink = Uri.parse(
      "nodus://chat/${Uri.encode(conversationId)}?title=${Uri.encode(title)}"
    )
    val openIntent = Intent(Intent.ACTION_VIEW, deepLink).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val openPendingIntent = PendingIntent.getActivity(
      applicationContext,
      ("msg:$conversationId").hashCode(),
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val groupKey = "nodus_conv_$conversationId"
    val notifId = if (messageId.isNotBlank()) ("msg:$messageId").hashCode() else System.currentTimeMillis().toInt()
    val summaryId = ("summary:$conversationId").hashCode()

    val messageNotif = NotificationCompat.Builder(applicationContext, CHANNEL_MESSAGES)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setGroup(groupKey)
      .setContentIntent(openPendingIntent)
      .build()

    val summaryNotif = NotificationCompat.Builder(applicationContext, CHANNEL_MESSAGES)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText("New messages")
      .setStyle(NotificationCompat.InboxStyle().addLine(body).setSummaryText(title))
      .setGroup(groupKey)
      .setGroupSummary(true)
      .setAutoCancel(true)
      .setContentIntent(openPendingIntent)
      .build()

    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify(notifId, messageNotif)
    nm.notify(summaryId, summaryNotif)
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
    val notif = NotificationCompat.Builder(applicationContext, CHANNEL_UPDATES)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(pi)
      .build()
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.notify("nodus_app_update".hashCode(), notif)
  }

  private fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val msgCh = NotificationChannel(CHANNEL_MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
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
    nm.createNotificationChannel(callCh)
    nm.createNotificationChannel(updCh)
  }
}
