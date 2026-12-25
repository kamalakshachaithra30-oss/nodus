package com.nodus.nearby

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import java.util.concurrent.ConcurrentHashMap

/**
 * Self-managed Android Telecom ConnectionService for Nodus VoIP calls.
 *
 * Registers Nodus calls with the OS Telecom framework so they coexist cleanly
 * with cellular SIM calls and respond to Bluetooth headset answer/end events.
 */
class NodusCallConnectionService : ConnectionService() {

  companion object {
    private const val ACCOUNT_ID = "nodus_voip_account"
    val activeConnections = ConcurrentHashMap<String, NodusCallConnection>()

    fun phoneAccountHandle(context: Context): PhoneAccountHandle {
      return PhoneAccountHandle(
        ComponentName(context, NodusCallConnectionService::class.java),
        ACCOUNT_ID
      )
    }

    fun registerPhoneAccount(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      runCatching {
        val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
        val handle = phoneAccountHandle(context)
        val account = PhoneAccount.builder(handle, "Nodus Calls")
          .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
          .build()
        tm.registerPhoneAccount(account)
      }
    }

    fun addIncomingCall(
      context: Context,
      callId: String,
      callerName: String,
      mediaKind: String
    ) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      runCatching {
        registerPhoneAccount(context)
        val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
        val extras = Bundle().apply {
          putString("callId", callId)
          putString("callerName", callerName)
          putString("mediaKind", mediaKind)
          putParcelable(
            TelecomManager.EXTRA_INCOMING_CALL_ADDRESS,
            Uri.fromParts("sip", callId.take(12), null)
          )
        }
        tm.addNewIncomingCall(phoneAccountHandle(context), extras)
      }
    }

    fun disconnectCall(callId: String, cause: Int = DisconnectCause.LOCAL) {
      val conn = activeConnections.remove(callId) ?: return
      runCatching {
        conn.setDisconnected(DisconnectCause(cause))
        conn.destroy()
      }
    }
  }

  override fun onCreateIncomingConnection(
    connectionManagerPhoneAccount: PhoneAccountHandle,
    request: ConnectionRequest
  ): Connection {
    val callId = request.extras.getString("callId") ?: ""
    val callerName = request.extras.getString("callerName") ?: "Incoming call"
    val conn = NodusCallConnection(applicationContext, callId)
    conn.connectionProperties = Connection.PROPERTY_SELF_MANAGED
    conn.setCallerDisplayName(callerName, TelecomManager.PRESENTATION_ALLOWED)
    conn.setAddress(request.address, TelecomManager.PRESENTATION_ALLOWED)
    conn.setInitializing()
    conn.setRinging()
    if (callId.isNotBlank()) {
      activeConnections[callId] = conn
    }
    return conn
  }

  override fun onCreateIncomingConnectionFailed(
    connectionManagerPhoneAccount: PhoneAccountHandle,
    request: ConnectionRequest
  ) {
    // Full-screen notification fallback in NodusFcmService still handles UI cleanly.
  }

  class NodusCallConnection(
    private val appContext: Context,
    private val callId: String
  ) : Connection() {

    override fun onShowIncomingCallUi() {
      // Handled by NodusFcmService full-screen intent / NodusIncomingCallActivity
    }

    override fun onAnswer() {
      setActive()
      NodusCallAudio.stopRingtone()
      NodusCallActionReceiver.dismissCallNotification(appContext, callId)
      NodusCallActionReceiver.openCallInMainApp(appContext, callId, autoAccept = true)
    }

    override fun onReject() {
      NodusCallAudio.stopRingtone()
      NodusCallActionReceiver.dismissCallNotification(appContext, callId)
      NodusNativePrefs.postCallDeclineAsync(appContext, callId)
      activeConnections.remove(callId)
      setDisconnected(DisconnectCause(DisconnectCause.REJECTED))
      destroy()
    }

    override fun onDisconnect() {
      NodusCallAudio.stopCallAudio(appContext)
      NodusCallActionReceiver.dismissCallNotification(appContext, callId)
      activeConnections.remove(callId)
      setDisconnected(DisconnectCause(DisconnectCause.LOCAL))
      destroy()
    }

    override fun onAbort() {
      onDisconnect()
    }
  }
}
