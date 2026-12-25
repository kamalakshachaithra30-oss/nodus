package com.nodus.nearby

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.telecom.DisconnectCause
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Native lock-screen incoming call Activity launched via `setFullScreenIntent`
 * from `NodusFcmService` when a high-priority data-only `call_invite` arrives
 * while the device is locked or the app is closed.
 */
class NodusIncomingCallActivity : Activity() {

  private var callId: String = ""

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableLockScreenFlags()

    callId = intent.getStringExtra("callId") ?: ""
    val callerName = intent.getStringExtra("callerName") ?: "Incoming call"
    val mediaKind = intent.getStringExtra("mediaKind") ?: "audio"
    val label = if (mediaKind == "video") "Incoming Video Call" else "Incoming Voice Call"

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setBackgroundColor(Color.parseColor("#070b14"))
      setPadding(64, 160, 64, 120)
    }

    val badge = TextView(this).apply {
      text = label.uppercase()
      setTextColor(Color.parseColor("#60a5fa"))
      textSize = 13f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }

    val avatar = TextView(this).apply {
      text = callerName.take(2).uppercase()
      setTextColor(Color.WHITE)
      textSize = 36f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(Color.parseColor("#1d4ed8"))
      }
      layoutParams = LinearLayout.LayoutParams(240, 240).apply {
        topMargin = 100
        bottomMargin = 56
      }
    }

    val nameView = TextView(this).apply {
      text = callerName
      setTextColor(Color.WHITE)
      textSize = 30f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }

    val subtitleView = TextView(this).apply {
      text = "Nodus Encrypted Call"
      setTextColor(Color.parseColor("#94a3b8"))
      textSize = 14f
      gravity = Gravity.CENTER
      setPadding(0, 18, 0, 0)
    }

    val spacer = LinearLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        0,
        1f
      )
    }

    val buttonsRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      )
    }

    val declineBtn = Button(this).apply {
      text = "Decline"
      setTextColor(Color.WHITE)
      textSize = 16f
      isAllCaps = false
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = 999f
        setColor(Color.parseColor("#ef4444"))
      }
      layoutParams = LinearLayout.LayoutParams(0, 150, 1f).apply { rightMargin = 28 }
      setOnClickListener {
        NodusCallAudio.stopRingtone()
        NodusCallActionReceiver.dismissCallNotification(this@NodusIncomingCallActivity, callId)
        NodusCallConnectionService.disconnectCall(callId, DisconnectCause.REJECTED)
        NodusNativePrefs.postCallDeclineAsync(this@NodusIncomingCallActivity, callId)
        finish()
      }
    }

    val answerBtn = Button(this).apply {
      text = "Answer"
      setTextColor(Color.WHITE)
      textSize = 16f
      isAllCaps = false
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = 999f
        setColor(Color.parseColor("#22c55e"))
      }
      layoutParams = LinearLayout.LayoutParams(0, 150, 1f).apply { leftMargin = 28 }
      setOnClickListener {
        NodusCallAudio.stopRingtone()
        NodusCallActionReceiver.dismissCallNotification(this@NodusIncomingCallActivity, callId)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
          km.requestDismissKeyguard(this@NodusIncomingCallActivity, null)
        }
        NodusCallActionReceiver.openCallInMainApp(
          this@NodusIncomingCallActivity,
          callId,
          autoAccept = true
        )
        finish()
      }
    }

    buttonsRow.addView(declineBtn)
    buttonsRow.addView(answerBtn)

    root.addView(badge)
    root.addView(avatar)
    root.addView(nameView)
    root.addView(subtitleView)
    root.addView(spacer)
    root.addView(buttonsRow)

    setContentView(root)
  }

  private fun enableLockScreenFlags() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
          WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      )
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }
}
