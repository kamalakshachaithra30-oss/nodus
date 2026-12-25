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
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Native lock-screen incoming call Activity launched via `setFullScreenIntent`
 * from `NodusFcmService` when a high-priority data-only `call_invite` arrives
 * while the device is locked or the app is closed.
 */
class NodusIncomingCallActivity : Activity() {

  private var callId: String = ""

  private fun dp(value: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      resources.displayMetrics
    ).toInt()
  }

  private fun buildInitials(name: String): String {
    val clean = name.trim().removePrefix("@")
    if (clean.isEmpty()) return "NC"
    val parts = clean.split(Regex("\\s+")).filter { it.isNotEmpty() }
    return if (parts.size >= 2) {
      "${parts[0].first()}${parts[1].first()}".uppercase()
    } else {
      clean.take(2).uppercase()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableLockScreenFlags()

    callId = intent.getStringExtra("callId") ?: ""
    val rawName = intent.getStringExtra("callerName")?.trim().orEmpty()
    val callerName = if (
      rawName.isEmpty() ||
      rawName.equals("Incoming voice call", ignoreCase = true) ||
      rawName.equals("Incoming video call", ignoreCase = true) ||
      rawName.equals("Incoming call", ignoreCase = true)
    ) {
      "Nodus Contact"
    } else {
      rawName
    }
    val mediaKind = intent.getStringExtra("mediaKind") ?: "audio"
    val label = if (mediaKind == "video") "Incoming Video Call" else "Incoming Voice Call"

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      background = GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        intArrayOf(
          Color.parseColor("#0b1530"),
          Color.parseColor("#070b14"),
          Color.parseColor("#050811")
        )
      )
      setPadding(dp(24), dp(68), dp(24), dp(48))
    }

    val badge = TextView(this).apply {
      text = label.uppercase()
      setTextColor(Color.parseColor("#93c5fd"))
      textSize = 11.5f
      letterSpacing = 0.08f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      setPadding(dp(16), dp(7), dp(16), dp(7))
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = 999f
        setColor(Color.parseColor("#1e293b"))
        setStroke(dp(1), Color.parseColor("#334155"))
      }
    }

    val avatarRing = FrameLayout(this).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(Color.parseColor("#102042"))
        setStroke(dp(2), Color.parseColor("#2563eb"))
      }
      layoutParams = LinearLayout.LayoutParams(dp(124), dp(124)).apply {
        topMargin = dp(44)
        bottomMargin = dp(24)
      }
    }

    val avatar = TextView(this).apply {
      text = buildInitials(callerName)
      setTextColor(Color.WHITE)
      textSize = 36f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      background = GradientDrawable(
        GradientDrawable.Orientation.TL_BR,
        intArrayOf(Color.parseColor("#2563eb"), Color.parseColor("#1d4ed8"))
      ).apply {
        shape = GradientDrawable.OVAL
      }
      layoutParams = FrameLayout.LayoutParams(dp(106), dp(106), Gravity.CENTER)
    }
    avatarRing.addView(avatar)

    val nameView = TextView(this).apply {
      text = callerName
      setTextColor(Color.WHITE)
      textSize = 28f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      maxLines = 2
    }

    val subtitleView = TextView(this).apply {
      text = "Nodus Call · Encrypted"
      setTextColor(Color.parseColor("#94a3b8"))
      textSize = 13.5f
      gravity = Gravity.CENTER
      setPadding(0, dp(8), 0, 0)
    }

    val spacer = LinearLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        0,
        1f
      )
    }

    val buttonsCard = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(dp(14), dp(14), dp(14), dp(14))
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(28).toFloat()
        setColor(Color.parseColor("#111827"))
        setStroke(dp(1), Color.parseColor("#1f2937"))
      }
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      )
    }

    val declineBtn = Button(this).apply {
      text = "Decline"
      setTextColor(Color.WHITE)
      textSize = 16f
      typeface = Typeface.DEFAULT_BOLD
      isAllCaps = false
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = 999f
        setColor(Color.parseColor("#ef4444"))
      }
      layoutParams = LinearLayout.LayoutParams(0, dp(54), 1f).apply { rightMargin = dp(8) }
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
      typeface = Typeface.DEFAULT_BOLD
      isAllCaps = false
      background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = 999f
        setColor(Color.parseColor("#22c55e"))
      }
      layoutParams = LinearLayout.LayoutParams(0, dp(54), 1f).apply { leftMargin = dp(8) }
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

    buttonsCard.addView(declineBtn)
    buttonsCard.addView(answerBtn)

    root.addView(badge)
    root.addView(avatarRing)
    root.addView(nameView)
    root.addView(subtitleView)
    root.addView(spacer)
    root.addView(buttonsCard)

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
