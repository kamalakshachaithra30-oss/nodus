package com.nodus.nearby

import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.os.Build
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * Real Android hardware call audio manager for Nodus WebRTC voice & video calls.
 *
 * Handles:
 *   - Saving & restoring previous AudioManager mode and speakerphone state
 *   - Audio focus request/abandonment (`MODE_IN_COMMUNICATION`)
 *   - Android 12+ (`setCommunicationDevice`) & legacy (`isSpeakerphoneOn` / Bluetooth SCO)
 *   - Proximity screen-off WakeLock when on earpiece (auto-released on speaker/Bluetooth/end)
 *   - System incoming ringtone & vibration respecting device ringer mode
 *   - Outgoing ringback tone generator
 */
object NodusCallAudio {
  private var savedMode: Int? = null
  private var savedSpeakerOn: Boolean? = null
  private var focusRequest: AudioFocusRequest? = null
  private var proximityLock: PowerManager.WakeLock? = null
  private var activeRingtone: Ringtone? = null
  private var activeVibrator: Vibrator? = null
  private var ringbackTone: ToneGenerator? = null
  private var currentRoute: String = "earpiece"
  private var active = false
  private var hotPlugReceiver: BroadcastReceiver? = null
  private var preferSpeakerFlag = false

  fun startCallAudio(context: Context, preferSpeaker: Boolean): Map<String, Any?> {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    stopRingtone()

    if (!active) {
      savedMode = am.mode
      @Suppress("DEPRECATION")
      savedSpeakerOn = am.isSpeakerphoneOn
      active = true
    }

    // Request transient communication audio focus
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        .build()
      focusRequest = req
      runCatching { am.requestAudioFocus(req) }
    } else {
      @Suppress("DEPRECATION")
      runCatching {
        am.requestAudioFocus(
          null,
          AudioManager.STREAM_VOICE_CALL,
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
        )
      }
    }

    am.mode = AudioManager.MODE_IN_COMMUNICATION
    preferSpeakerFlag = preferSpeaker
    registerHotPlugReceiver(context)
    val routes = getAvailableRoutes(am)
    val initialRoute = when {
      routes.contains("bluetooth") -> "bluetooth"
      routes.contains("wired_headset") -> "wired_headset"
      preferSpeaker -> "speaker"
      else -> "earpiece"
    }
    applyRoute(context, am, initialRoute)
    return buildStatus(am)
  }

  private fun registerHotPlugReceiver(context: Context) {
    if (hotPlugReceiver != null) return
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        if (!active) return
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        when (intent.action) {
          Intent.ACTION_HEADSET_PLUG -> {
            val state = intent.getIntExtra("state", 0)
            if (state == 1) {
              applyRoute(ctx, am, "wired_headset")
            } else if (currentRoute == "wired_headset") {
              val routes = getAvailableRoutes(am)
              val fallback = when {
                routes.contains("bluetooth") -> "bluetooth"
                preferSpeakerFlag -> "speaker"
                else -> "earpiece"
              }
              applyRoute(ctx, am, fallback)
            }
          }
          BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED -> {
            val btState = intent.getIntExtra(
              BluetoothProfile.EXTRA_STATE,
              BluetoothProfile.STATE_DISCONNECTED
            )
            if (btState == BluetoothProfile.STATE_CONNECTED) {
              applyRoute(ctx, am, "bluetooth")
            } else if (btState == BluetoothProfile.STATE_DISCONNECTED && currentRoute == "bluetooth") {
              val routes = getAvailableRoutes(am)
              val fallback = when {
                routes.contains("wired_headset") -> "wired_headset"
                preferSpeakerFlag -> "speaker"
                else -> "earpiece"
              }
              applyRoute(ctx, am, fallback)
            }
          }
        }
      }
    }
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_HEADSET_PLUG)
      addAction(BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED)
    }
    runCatching {
      context.applicationContext.registerReceiver(receiver, filter)
      hotPlugReceiver = receiver
    }
  }

  private fun unregisterHotPlugReceiver(context: Context) {
    hotPlugReceiver?.let { r ->
      runCatching { context.applicationContext.unregisterReceiver(r) }
    }
    hotPlugReceiver = null
  }

  fun setRoute(context: Context, route: String): Map<String, Any?> {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    applyRoute(context, am, route)
    return buildStatus(am)
  }

  fun getStatus(context: Context): Map<String, Any?> {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    return buildStatus(am)
  }

  private fun applyRoute(context: Context, am: AudioManager, route: String) {
    currentRoute = route
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val devs = am.availableCommunicationDevices
      val target = when (route) {
        "speaker" -> devs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
        "bluetooth" -> devs.firstOrNull {
          it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
        }
        "wired_headset" -> devs.firstOrNull {
          it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        else -> devs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
      }
      if (target != null) {
        runCatching { am.setCommunicationDevice(target) }
      } else {
        runCatching { am.clearCommunicationDevice() }
      }
    } else {
      @Suppress("DEPRECATION")
      when (route) {
        "bluetooth" -> {
          am.isSpeakerphoneOn = false
          runCatching {
            am.startBluetoothSco()
            am.isBluetoothScoOn = true
          }
        }
        "speaker" -> {
          runCatching {
            if (am.isBluetoothScoOn) {
              am.isBluetoothScoOn = false
              am.stopBluetoothSco()
            }
          }
          am.isSpeakerphoneOn = true
        }
        else -> {
          runCatching {
            if (am.isBluetoothScoOn) {
              am.isBluetoothScoOn = false
              am.stopBluetoothSco()
            }
          }
          am.isSpeakerphoneOn = false
        }
      }
    }

    // Proximity sensor screen-off lock only during earpiece voice calls
    if (route == "earpiece" && active) {
      acquireProximity(context)
    } else {
      releaseProximity()
    }
  }

  private fun acquireProximity(context: Context) {
    if (proximityLock?.isHeld == true) return
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    if (!pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
    val lock = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "nodus:call_proximity")
    lock.setReferenceCounted(false)
    runCatching { lock.acquire(2 * 60 * 60 * 1000L) }
    proximityLock = lock
  }

  private fun releaseProximity() {
    runCatching {
      if (proximityLock?.isHeld == true) proximityLock?.release()
    }
    proximityLock = null
  }

  fun startIncomingRingtone(context: Context) {
    stopRingtone()
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val ringerMode = am.ringerMode

    if (ringerMode == AudioManager.RINGER_MODE_NORMAL) {
      runCatching {
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        val rt = RingtoneManager.getRingtone(context, uri)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          rt?.isLooping = true
        }
        rt?.play()
        activeRingtone = rt
      }
    }

    if (ringerMode == AudioManager.RINGER_MODE_NORMAL || ringerMode == AudioManager.RINGER_MODE_VIBRATE) {
      runCatching {
        val vib = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
          @Suppress("DEPRECATION")
          context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        val pattern = longArrayOf(0, 600, 900)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          vib.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
          @Suppress("DEPRECATION")
          vib.vibrate(pattern, 0)
        }
        activeVibrator = vib
      }
    }
  }

  fun startOutgoingRingback() {
    stopRingback()
    runCatching {
      val tg = ToneGenerator(AudioManager.STREAM_VOICE_CALL, 55)
      tg.startTone(ToneGenerator.TONE_SUP_RINGTONE)
      ringbackTone = tg
    }
  }

  fun stopRingback() {
    runCatching {
      ringbackTone?.stopTone()
      ringbackTone?.release()
    }
    ringbackTone = null
  }

  fun stopRingtone() {
    stopRingback()
    runCatching { activeRingtone?.stop() }
    activeRingtone = null
    runCatching { activeVibrator?.cancel() }
    activeVibrator = null
  }

  fun stopCallAudio(context: Context) {
    stopRingtone()
    releaseProximity()
    unregisterHotPlugReceiver(context)
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      runCatching { am.clearCommunicationDevice() }
    } else {
      @Suppress("DEPRECATION")
      runCatching {
        if (am.isBluetoothScoOn) {
          am.isBluetoothScoOn = false
          am.stopBluetoothSco()
        }
      }
    }

    savedSpeakerOn?.let { prev ->
      @Suppress("DEPRECATION")
      runCatching { am.isSpeakerphoneOn = prev }
    }
    savedMode?.let { prev ->
      runCatching { am.mode = prev }
    }
    focusRequest?.let { req ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        runCatching { am.abandonAudioFocusRequest(req) }
      }
    }
    focusRequest = null
    savedMode = null
    savedSpeakerOn = null
    currentRoute = "earpiece"
    active = false
  }

  private fun getAvailableRoutes(am: AudioManager): List<String> {
    val routes = mutableListOf("earpiece", "speaker")
    val devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val hasBt = devices.any {
      it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
        it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
        it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
    }
    val hasWired = devices.any {
      it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
        it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
        it.type == AudioDeviceInfo.TYPE_USB_HEADSET
    }
    if (hasBt) routes.add("bluetooth")
    if (hasWired) routes.add("wired_headset")
    return routes
  }

  private fun buildStatus(am: AudioManager): Map<String, Any?> {
    return mapOf(
      "activeRoute" to currentRoute,
      "availableRoutes" to getAvailableRoutes(am),
      "speakerOn" to (currentRoute == "speaker")
    )
  }
}
