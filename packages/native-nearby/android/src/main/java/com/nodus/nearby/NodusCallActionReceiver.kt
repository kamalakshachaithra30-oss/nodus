package com.nodus.nearby

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.telecom.DisconnectCause

/**
 * Handles native Answer / Decline action buttons posted by `NodusFcmService`
 * on the full-screen incoming call notification.
 */
class NodusCallActionReceiver : BroadcastReceiver() {

  companion object {
    const val ACTION_ANSWER = "com.nodus.nearby.ACTION_CALL_ANSWER"
    const val ACTION_DECLINE = "com.nodus.nearby.ACTION_CALL_DECLINE"
    const val EXTRA_CALL_ID = "callId"
    const val EXTRA_MEDIA_KIND = "mediaKind"

    fun callNotificationId(callId: String): Int = ("call:$callId").hashCode()

    fun dismissCallNotification(context: Context, callId: String) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(callNotificationId(callId))
    }

    fun openCallInMainApp(context: Context, callId: String, autoAccept: Boolean) {
      val deepLink = Uri.parse(
        "nodus://call?callId=${Uri.encode(callId)}&autoAccept=${if (autoAccept) "1" else "0"}"
      )
      val intent = Intent(Intent.ACTION_VIEW, deepLink).apply {
        setPackage(context.packageName)
        addFlags(
          Intent.FLAG_ACTIVITY_NEW_TASK or
            Intent.FLAG_ACTIVITY_SINGLE_TOP or
            Intent.FLAG_ACTIVITY_CLEAR_TOP
        )
      }
      runCatching { context.startActivity(intent) }
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: return
    when (intent.action) {
      ACTION_ANSWER -> {
        NodusCallAudio.stopRingtone()
        dismissCallNotification(context, callId)
        openCallInMainApp(context, callId, autoAccept = true)
      }
      ACTION_DECLINE -> {
        NodusCallAudio.stopRingtone()
        dismissCallNotification(context, callId)
        NodusCallConnectionService.disconnectCall(callId, DisconnectCause.REJECTED)
        NodusNativePrefs.postCallDeclineAsync(context, callId)
      }
    }
  }
}
