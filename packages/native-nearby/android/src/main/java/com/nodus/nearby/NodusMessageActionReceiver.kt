package com.nodus.nearby

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput

/**
 * Handles interactive notification shade actions for message alerts even when
 * Nodus JS is closed or suspended:
 *  - `ACTION_REPLY`: Sends inline RemoteInput text via authenticated backend API
 *    (or queues it in `NodusNativePrefs` if offline for flush on next app sync).
 *  - `ACTION_MARK_READ`: Posts a genuine `/api/v1/conversations/:id/read` ACK
 *    and clears the conversation's grouped notifications.
 *  - `ACTION_DISMISS`: Intentionally does NOT mark messages read on the backend.
 */
class NodusMessageActionReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION_REPLY = "com.nodus.nearby.ACTION_MSG_REPLY"
    const val ACTION_MARK_READ = "com.nodus.nearby.ACTION_MSG_MARK_READ"
    const val ACTION_DISMISS = "com.nodus.nearby.ACTION_MSG_DISMISS"
    const val KEY_REPLY_TEXT = "nodus_remote_reply_text"
    const val EXTRA_CONVERSATION_ID = "conversationId"
    const val EXTRA_NOTIF_ID = "notifId"
    const val EXTRA_TITLE = "title"
    const val EXTRA_CHANNEL_ID = "channelId"

    fun dismissConversationNotifications(context: Context, conversationId: String) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val ids = NodusNativePrefs.consumeConversationNotificationIds(context, conversationId)
      ids.forEach { nm.cancel(it) }
      nm.cancel(("summary:$conversationId").hashCode())
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    val conversationId = intent.getStringExtra(EXTRA_CONVERSATION_ID) ?: return
    val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, ("msg:$conversationId").hashCode())
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "Conversation"
    val channelId = intent.getStringExtra(EXTRA_CHANNEL_ID) ?: NodusFcmService.CHANNEL_MESSAGES

    when (intent.action) {
      ACTION_REPLY -> {
        val replyBundle = RemoteInput.getResultsFromIntent(intent)
        val replyText = replyBundle?.getCharSequence(KEY_REPLY_TEXT)?.toString()?.trim()
        if (replyText.isNullOrEmpty()) return

        val pending = goAsync()
        Thread {
          try {
            val sent = NodusNativePrefs.postDirectReplyBlocking(context, conversationId, replyText)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val confirm = NotificationCompat.Builder(context, channelId)
              .setSmallIcon(context.applicationInfo.icon)
              .setContentTitle(title)
              .setContentText(if (sent) "Reply sent" else "Saved offline — will send when online")
              .setTimeoutAfter(2500L)
              .setAutoCancel(true)
              .build()
            nm.notify(notifId, confirm)
            if (sent) {
              NodusNativePrefs.postMarkReadAsync(context, conversationId)
              dismissConversationNotifications(context, conversationId)
            }
          } finally {
            pending.finish()
          }
        }.start()
      }

      ACTION_MARK_READ -> {
        NodusNativePrefs.postMarkReadAsync(context, conversationId)
        dismissConversationNotifications(context, conversationId)
      }

      ACTION_DISMISS -> {
        // Dismissing a notification must NEVER falsely mark messages as read.
        NodusNativePrefs.consumeConversationNotificationIds(context, conversationId)
      }
    }
  }
}
