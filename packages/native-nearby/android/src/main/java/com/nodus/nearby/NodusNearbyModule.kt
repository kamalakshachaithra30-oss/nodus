package com.nodus.nearby

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.util.Base64
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.nearby.Nearby
import com.google.android.gms.nearby.connection.AdvertisingOptions
import com.google.android.gms.nearby.connection.ConnectionInfo
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback
import com.google.android.gms.nearby.connection.ConnectionResolution
import com.google.android.gms.nearby.connection.ConnectionsClient
import com.google.android.gms.nearby.connection.ConnectionsStatusCodes
import com.google.android.gms.nearby.connection.DiscoveredEndpointInfo
import com.google.android.gms.nearby.connection.DiscoveryOptions
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback
import com.google.android.gms.nearby.connection.Payload
import com.google.android.gms.nearby.connection.PayloadCallback
import com.google.android.gms.nearby.connection.PayloadTransferUpdate
import com.google.android.gms.nearby.connection.Strategy
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Nodus Android Native Nearby Module (Expo Modules API / New Architecture).
 *
 * Uses Google Nearby Connections SDK (`play-services-nearby`) with explicit
 * Android 12–15+ runtime permissions and manual radio-state checks.
 *
 * IMPORTANT (Late-2026 Android API Policy):
 *   Does NOT assume Nearby Connections can automatically turn on Bluetooth or Wi-Fi.
 *   Always inspects radio state and prompts the user via system settings flows.
 */
class NodusNearbyModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context unavailable.")

  private val connectionsClient: ConnectionsClient by lazy {
    Nearby.getConnectionsClient(context)
  }

  private val peers = ConcurrentHashMap<String, MutableMap<String, Any?>>()
  private val payloadTransferMap = ConcurrentHashMap<Long, String>() // payloadId -> transferId

  override fun definition() = ModuleDefinition {
    Name("NodusNearby")

    Events(
      "onPeerFound",
      "onPeerLost",
      "onConnectionRequested",
      "onConnectionStateChanged",
      "onFrameReceived",
      "onTransferProgress",
      "onRadioStatusChanged",
      "onError"
    )

    OnCreate {
      NodusNearbyForegroundService.onStopRequested = {
        runCatching {
          connectionsClient.stopAdvertising()
          connectionsClient.stopDiscovery()
        }
        sendEvent("onRadioStatusChanged", buildRadioStatus())
      }
    }

    OnDestroy {
      NodusNearbyForegroundService.onStopRequested = null
      runCatching { NodusCallAudio.stopCallAudio(context) }
      runCatching {
        connectionsClient.stopAdvertising()
        connectionsClient.stopDiscovery()
        connectionsClient.stopAllEndpoints()
      }
    }

    Function("isAvailable") {
      val code = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
      code == ConnectionResult.SUCCESS
    }

    Function("getPlatform") { "android" }

    AsyncFunction("getRadioStatus") { buildRadioStatus() }

    AsyncFunction("requestRequiredPermissions") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(buildRadioStatus())
        return@AsyncFunction
      }
      val missing = requiredRuntimePermissions().filter {
        ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED
      }
      if (missing.isNotEmpty()) {
        ActivityCompat.requestPermissions(activity, missing.toTypedArray(), 9401)
      }
      promise.resolve(buildRadioStatus())
    }

    AsyncFunction("openRadioSettings") { target: String ->
      val action = when (target) {
        "bluetooth" -> Settings.ACTION_BLUETOOTH_SETTINGS
        "wifi" -> Settings.ACTION_WIFI_SETTINGS
        "location" -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
        else -> Settings.ACTION_APPLICATION_DETAILS_SETTINGS
      }
      val intent = Intent(action).apply {
        if (action == Settings.ACTION_APPLICATION_DETAILS_SETTINGS) {
          data = Uri.fromParts("package", context.packageName, null)
        }
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
    }

    AsyncFunction("startAdvertising") { options: Map<String, Any?>, promise: Promise ->
      val status = buildRadioStatus()
      val blockers = status["blockingReasons"] as? List<*> ?: emptyList<String>()
      if (blockers.isNotEmpty()) {
        promise.reject("NEARBY_BLOCKED", blockers.joinToString(","), null)
        return@AsyncFunction
      }
      val endpointName = options["anonymousEndpointName"] as? String
        ?: return@AsyncFunction promise.reject("VALIDATION_ERROR", "Missing anonymousEndpointName", null)
      val serviceId = options["serviceId"] as? String ?: "app.nodus.nearby.v1"
      val strategy = parseStrategy(options["strategy"] as? String)
      val useFg = options["useForegroundService"] as? Boolean ?: false

      if (useFg) {
        runCatching { NodusNearbyForegroundService.start(context) }
      }

      val advOptions = AdvertisingOptions.Builder()
        .setStrategy(strategy)
        .build()

      connectionsClient.startAdvertising(
        endpointName,
        serviceId,
        connectionLifecycleCallback,
        advOptions
      ).addOnSuccessListener {
        sendEvent("onRadioStatusChanged", buildRadioStatus())
        promise.resolve(null)
      }.addOnFailureListener { err ->
        val code = mapGmsError(err)
        sendEvent("onError", mapOf("code" to code, "message" to (err.message ?: "Advertising failed")))
        promise.reject(code, err.message, err)
      }
    }

    AsyncFunction("stopAdvertising") {
      connectionsClient.stopAdvertising()
      if (NodusNearbyForegroundService.isRunning) {
        runCatching { NodusNearbyForegroundService.stop(context) }
      }
      sendEvent("onRadioStatusChanged", buildRadioStatus())
    }

    AsyncFunction("startDiscovery") { options: Map<String, Any?>, promise: Promise ->
      val status = buildRadioStatus()
      val blockers = status["blockingReasons"] as? List<*> ?: emptyList<String>()
      if (blockers.isNotEmpty()) {
        promise.reject("NEARBY_BLOCKED", blockers.joinToString(","), null)
        return@AsyncFunction
      }
      val serviceId = options["serviceId"] as? String ?: "app.nodus.nearby.v1"
      val strategy = parseStrategy(options["strategy"] as? String)
      val batterySaver = options["batterySaver"] as? Boolean ?: true

      val discOptions = DiscoveryOptions.Builder()
        .setStrategy(strategy)
        .setLowPower(batterySaver)
        .build()

      connectionsClient.startDiscovery(
        serviceId,
        endpointDiscoveryCallback,
        discOptions
      ).addOnSuccessListener {
        promise.resolve(null)
      }.addOnFailureListener { err ->
        val code = mapGmsError(err)
        sendEvent("onError", mapOf("code" to code, "message" to (err.message ?: "Discovery failed")))
        promise.reject(code, err.message, err)
      }
    }

    AsyncFunction("stopDiscovery") {
      connectionsClient.stopDiscovery()
    }

    AsyncFunction("requestConnection") { endpointId: String, anonymousName: String, promise: Promise ->
      connectionsClient.requestConnection(
        anonymousName,
        endpointId,
        connectionLifecycleCallback
      ).addOnSuccessListener {
        promise.resolve(null)
      }.addOnFailureListener { err ->
        promise.reject(mapGmsError(err), err.message, err)
      }
    }

    AsyncFunction("acceptConnection") { endpointId: String, promise: Promise ->
      connectionsClient.acceptConnection(endpointId, payloadCallback)
        .addOnSuccessListener { promise.resolve(null) }
        .addOnFailureListener { err -> promise.reject(mapGmsError(err), err.message, err) }
    }

    AsyncFunction("rejectConnection") { endpointId: String, promise: Promise ->
      connectionsClient.rejectConnection(endpointId)
        .addOnSuccessListener { promise.resolve(null) }
        .addOnFailureListener { err -> promise.reject(mapGmsError(err), err.message, err) }
    }

    AsyncFunction("disconnect") { endpointId: String ->
      connectionsClient.disconnectFromEndpoint(endpointId)
      peers[endpointId]?.set("connectionState", "disconnected")
    }

    AsyncFunction("disconnectAll") {
      connectionsClient.stopAdvertising()
      connectionsClient.stopDiscovery()
      connectionsClient.stopAllEndpoints()
      if (NodusNearbyForegroundService.isRunning) {
        runCatching { NodusNearbyForegroundService.stop(context) }
      }
      peers.clear()
      sendEvent("onRadioStatusChanged", buildRadioStatus())
    }

    AsyncFunction("sendBytes") { endpointId: String, payloadBase64: String, promise: Promise ->
      try {
        val bytes = Base64.decode(payloadBase64, Base64.DEFAULT)
        val payload = Payload.fromBytes(bytes)
        connectionsClient.sendPayload(endpointId, payload)
          .addOnSuccessListener {
            promise.resolve(mapOf("payloadId" to payload.id.toString()))
          }
          .addOnFailureListener { err ->
            promise.reject(mapGmsError(err), err.message, err)
          }
      } catch (err: Exception) {
        promise.reject("UNKNOWN_ERROR", err.message, err)
      }
    }

    AsyncFunction("sendFile") { endpointId: String, fileUri: String, transferId: String, promise: Promise ->
      try {
        val uri = Uri.parse(fileUri)
        val pfd: ParcelFileDescriptor = if (uri.scheme == "content") {
          context.contentResolver.openFileDescriptor(uri, "r")
            ?: throw IllegalArgumentException("Could not open content URI")
        } else {
          val path = uri.path ?: fileUri
          ParcelFileDescriptor.open(File(path), ParcelFileDescriptor.MODE_READ_ONLY)
        }
        val payload = Payload.fromFile(pfd)
        payloadTransferMap[payload.id] = transferId
        connectionsClient.sendPayload(endpointId, payload)
          .addOnSuccessListener {
            promise.resolve(mapOf("payloadId" to payload.id.toString()))
          }
          .addOnFailureListener { err ->
            promise.reject(mapGmsError(err), err.message, err)
          }
      } catch (err: Exception) {
        promise.reject("UNKNOWN_ERROR", err.message, err)
      }
    }

    AsyncFunction("cancelTransfer") { payloadId: String, promise: Promise ->
      val numericId = payloadId.toLongOrNull()
        ?: return@AsyncFunction promise.reject("VALIDATION_ERROR", "Invalid payloadId", null)
      connectionsClient.cancelPayload(numericId)
        .addOnSuccessListener { promise.resolve(null) }
        .addOnFailureListener { err -> promise.reject(mapGmsError(err), err.message, err) }
    }

    AsyncFunction("getNearbyDevices") {
      peers.values.toList()
    }

    AsyncFunction("getConnectionStatus") { endpointId: String ->
      (peers[endpointId]?.get("connectionState") as? String) ?: "disconnected"
    }

    // Phase 2: Real Android hardware call audio routing, proximity lock & ringtones
    AsyncFunction("callAudioStart") { preferSpeaker: Boolean ->
      NodusCallAudio.startCallAudio(context, preferSpeaker)
    }

    AsyncFunction("callAudioSetRoute") { route: String ->
      NodusCallAudio.setRoute(context, route)
    }

    AsyncFunction("callAudioGetStatus") {
      NodusCallAudio.getStatus(context)
    }

    AsyncFunction("callAudioStartRingtone") {
      NodusCallAudio.startIncomingRingtone(context)
    }

    AsyncFunction("callAudioStartRingback") {
      NodusCallAudio.startOutgoingRingback()
    }

    AsyncFunction("callAudioStopRingtone") {
      NodusCallAudio.stopRingtone()
    }

    AsyncFunction("callAudioStop") {
      NodusCallAudio.stopCallAudio(context)
    }

    AsyncFunction("copyTextToClipboard") { text: String ->
      val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
      cm.setPrimaryClip(android.content.ClipData.newPlainText("Nodus", text))
      true
    }

    // Native Telecom ConnectionService, FCM background auth bridge & Android 14+ full-screen check
    AsyncFunction("syncAuthSession") { apiUrl: String, accessToken: String, deviceId: String ->
      NodusNativePrefs.saveAuthSession(context, apiUrl, accessToken, deviceId)
      true
    }

    AsyncFunction("clearAuthSession") {
      NodusNativePrefs.clearAuthSession(context)
      true
    }

    AsyncFunction("registerCallAccount") {
      NodusCallConnectionService.registerPhoneAccount(context)
      true
    }

    AsyncFunction("canUseFullScreenIntent") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        nm.canUseFullScreenIntent()
      } else {
        true
      }
    }

    AsyncFunction("openFullScreenIntentSettings") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
          data = Uri.parse("package:${context.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
      }
      true
    }

    // Phase 5: Native notification privacy prefs, cross-runtime dedup, grouped cleanup & offline reply queue
    AsyncFunction("syncNotificationPrefs") {
      showPreviews: Boolean,
      senderNameOnly: Boolean,
      hideLockScreenContent: Boolean,
      soundEnabled: Boolean,
      vibrationEnabled: Boolean,
      groupNotificationsEnabled: Boolean ->
      NodusNativePrefs.saveNotificationPrefs(
        context,
        showPreviews,
        senderNameOnly,
        hideLockScreenContent,
        soundEnabled,
        vibrationEnabled,
        groupNotificationsEnabled
      )
      true
    }

    AsyncFunction("setActiveConversationNative") { conversationId: String? ->
      NodusNativePrefs.setActiveConversationId(context, conversationId)
      true
    }

    AsyncFunction("setAppForegroundNative") { inForeground: Boolean ->
      NodusNativePrefs.setAppInForeground(context, inForeground)
      true
    }

    AsyncFunction("claimMessageNotifiedNative") { messageId: String ->
      NodusNativePrefs.claimMessageNotificationId(context, messageId)
    }

    AsyncFunction("dismissNativeConversationNotifications") { conversationId: String ->
      NodusMessageActionReceiver.dismissConversationNotifications(context, conversationId)
      true
    }

    AsyncFunction("dismissNativeCallNotification") { callId: String ->
      NodusCallAudio.stopRingtone()
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
      nm.cancel(NodusCallActionReceiver.callNotificationId(callId))
      true
    }

    AsyncFunction("openNotificationSettings") {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.fromParts("package", context.packageName, null)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      }
      context.startActivity(intent)
      true
    }

    AsyncFunction("getPendingNativeReplies") {
      NodusNativePrefs.getPendingRepliesJson(context)
    }

    AsyncFunction("clearPendingNativeReplies") {
      NodusNativePrefs.clearPendingReplies(context)
      true
    }

    AsyncFunction("getOrCreateIdentityKey") {
      val info = NodusKeystore.getOrCreateIdentityKey(context.packageManager)
      mapOf(
        "publicKeySpkiBase64" to info.publicKeySpkiBase64,
        "fingerprint" to info.fingerprint,
        "hardwareBacked" to info.hardwareBacked
      )
    }

    AsyncFunction("signChallenge") { challengeBase64: String ->
      NodusKeystore.signChallenge(challengeBase64)
    }

    // Phase 7: Hardware/TEE-backed Android Keystore AES-256-GCM encryption
    AsyncFunction("encryptSensitiveText") { plaintext: String ->
      NodusKeystore.encryptSensitive(context.packageManager, plaintext)
    }

    AsyncFunction("decryptSensitiveText") { payload: String ->
      NodusKeystore.decryptSensitive(context.packageManager, payload)
    }
  }

  private val endpointDiscoveryCallback = object : EndpointDiscoveryCallback() {
    override fun onEndpointFound(endpointId: String, info: DiscoveredEndpointInfo) {
      val parsed = parseAnonymousName(info.endpointName)
      val peer = mutableMapOf<String, Any?>(
        "endpointId" to endpointId,
        "endpointName" to info.endpointName,
        "platform" to parsed.first,
        "beaconTag" to parsed.second,
        "rssi" to null,
        "medium" to "nearby_connections",
        "connectionState" to "discovered",
        "lastSeenAtMs" to System.currentTimeMillis().toDouble(),
        "verifiedDeviceId" to null,
        "verifiedDeviceName" to null,
        "safetyFingerprint" to null,
      )
      peers[endpointId] = peer
      sendEvent("onPeerFound", peer)
    }

    override fun onEndpointLost(endpointId: String) {
      peers.remove(endpointId)
      sendEvent("onPeerLost", mapOf("endpointId" to endpointId))
    }
  }

  private val connectionLifecycleCallback = object : ConnectionLifecycleCallback() {
    override fun onConnectionInitiated(endpointId: String, info: ConnectionInfo) {
      val parsed = parseAnonymousName(info.endpointName)
      peers[endpointId]?.set("connectionState", "awaiting_approval")
      sendEvent(
        "onConnectionRequested",
        mapOf(
          "requestId" to endpointId,
          "endpointId" to endpointId,
          "endpointName" to info.endpointName,
          "authDigits" to info.authenticationDigits,
          "isIncoming" to info.isIncomingConnection,
          "platform" to parsed.first,
        )
      )
    }

    override fun onConnectionResult(endpointId: String, result: ConnectionResolution) {
      val statusCode = result.status.statusCode
      val state = when (statusCode) {
        ConnectionsStatusCodes.STATUS_OK -> "connected"
        ConnectionsStatusCodes.STATUS_CONNECTION_REJECTED -> "rejected"
        else -> "failed"
      }
      peers[endpointId]?.set("connectionState", state)
      sendEvent(
        "onConnectionStateChanged",
        mapOf(
          "endpointId" to endpointId,
          "state" to state,
          "medium" to "nearby_connections",
        )
      )
    }

    override fun onDisconnected(endpointId: String) {
      peers[endpointId]?.set("connectionState", "disconnected")
      sendEvent(
        "onConnectionStateChanged",
        mapOf(
          "endpointId" to endpointId,
          "state" to "disconnected",
          "medium" to "nearby_connections",
        )
      )
    }
  }

  private val payloadCallback = object : PayloadCallback() {
    override fun onPayloadReceived(endpointId: String, payload: Payload) {
      if (payload.type == Payload.Type.BYTES) {
        val bytes = payload.asBytes() ?: return
        val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        sendEvent(
          "onFrameReceived",
          mapOf(
            "endpointId" to endpointId,
            "payloadBase64" to base64,
          )
        )
      }
      // File payloads complete inside onPayloadTransferUpdate once SUCCESS fires.
    }

    override fun onPayloadTransferUpdate(endpointId: String, update: PayloadTransferUpdate) {
      val transferId = payloadTransferMap[update.payloadId] ?: update.payloadId.toString()
      val status = when (update.status) {
        PayloadTransferUpdate.Status.IN_PROGRESS -> "in_progress"
        PayloadTransferUpdate.Status.SUCCESS -> "success"
        PayloadTransferUpdate.Status.CANCELED -> "cancelled"
        else -> "failure"
      }
      sendEvent(
        "onTransferProgress",
        mapOf(
          "transferId" to transferId,
          "endpointId" to endpointId,
          "direction" to "receive",
          "bytesTransferred" to update.bytesTransferred.toDouble(),
          "totalBytes" to update.totalBytes.toDouble(),
          "status" to status,
        )
      )
      if (status != "in_progress") {
        payloadTransferMap.remove(update.payloadId)
      }
    }
  }

  private fun parseStrategy(value: String?): Strategy = when (value) {
    "star" -> Strategy.P2P_STAR
    "point_to_point" -> Strategy.P2P_POINT_TO_POINT
    else -> Strategy.P2P_CLUSTER
  }

  private fun parseAnonymousName(name: String): Pair<String, String?> {
    val regex = Regex("^ND(\\d+):([AIW]):([a-f0-9]{6,24})$", RegexOption.IGNORE_CASE)
    val match = regex.matchEntire(name.trim()) ?: return Pair("unknown", null)
    val p = when (match.groupValues[2].uppercase()) {
      "A" -> "android"
      "I" -> "ios"
      "W" -> "web"
      else -> "unknown"
    }
    return Pair(p, match.groupValues[3].lowercase())
  }

  private fun requiredRuntimePermissions(): List<String> {
    val list = mutableListOf<String>()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      list.add(Manifest.permission.BLUETOOTH_SCAN)
      list.add(Manifest.permission.BLUETOOTH_ADVERTISE)
      list.add(Manifest.permission.BLUETOOTH_CONNECT)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      list.add(Manifest.permission.NEARBY_WIFI_DEVICES)
      list.add(Manifest.permission.POST_NOTIFICATIONS)
    } else {
      list.add(Manifest.permission.ACCESS_FINE_LOCATION)
    }
    return list
  }

  private fun permState(permission: String, required: Boolean = true): String {
    if (!required) return "not_required"
    return if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED) {
      "granted"
    } else {
      "denied"
    }
  }

  private fun buildRadioStatus(): Map<String, Any> {
    val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    val btAdapter = btManager?.adapter
    val btState = when {
      btAdapter == null -> "unsupported"
      btAdapter.isEnabled -> "on"
      else -> "off"
    }

    val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    val wifiState = when {
      wifiManager == null -> "unsupported"
      wifiManager.isWifiEnabled -> "on"
      else -> "off"
    }

    val wifiAwareSupported = context.packageManager.hasSystemFeature(PackageManager.FEATURE_WIFI_AWARE)
    val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    val locationEnabled = locationManager?.let {
      it.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
        it.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    } ?: false

    val isApi31Plus = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    val isApi33Plus = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

    val btScan = permState(Manifest.permission.BLUETOOTH_SCAN, isApi31Plus)
    val btAdv = permState(Manifest.permission.BLUETOOTH_ADVERTISE, isApi31Plus)
    val btConn = permState(Manifest.permission.BLUETOOTH_CONNECT, isApi31Plus)
    val nearbyWifi = permState(Manifest.permission.NEARBY_WIFI_DEVICES, isApi33Plus)
    val notifications = permState(Manifest.permission.POST_NOTIFICATIONS, isApi33Plus)
    val locationPerm = permState(Manifest.permission.ACCESS_FINE_LOCATION, !isApi33Plus)

    val blocking = mutableListOf<String>()
    val gmsCode = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
    if (gmsCode != ConnectionResult.SUCCESS) blocking.add("PLAY_SERVICES_UNAVAILABLE")
    if (btState == "off") blocking.add("BLUETOOTH_DISABLED")
    if (btState == "unsupported") blocking.add("RADIO_UNAVAILABLE")
    if (wifiState == "off") blocking.add("WIFI_DISABLED")
    if (btScan == "denied" || btAdv == "denied" || btConn == "denied" || nearbyWifi == "denied" || locationPerm == "denied") {
      blocking.add("PERMISSION_DENIED")
    }
    if (!isApi33Plus && !locationEnabled) {
      blocking.add("LOCATION_DISABLED")
    }

    val ready = blocking.isEmpty()
    return mapOf(
      "platform" to "android",
      "bluetooth" to btState,
      "wifi" to wifiState,
      "wifiAware" to (if (wifiAwareSupported) "on" else "unsupported"),
      "locationService" to (if (locationEnabled) "on" else "off"),
      "permissions" to mapOf(
        "bluetoothScan" to btScan,
        "bluetoothAdvertise" to btAdv,
        "bluetoothConnect" to btConn,
        "nearbyWifiDevices" to nearbyWifi,
        "localNetwork" to "not_required",
        "notifications" to notifications,
        "location" to locationPerm,
      ),
      "canAdvertise" to ready,
      "canDiscover" to ready,
      "foregroundServiceActive" to NodusNearbyForegroundService.isRunning,
      "blockingReasons" to blocking,
    )
  }

  private fun mapGmsError(err: Throwable): String {
    val msg = err.message?.uppercase() ?: ""
    return when {
      msg.contains("BLUETOOTH") -> "BLUETOOTH_DISABLED"
      msg.contains("WIFI") -> "WIFI_DISABLED"
      msg.contains("MISSING_PERMISSION") || msg.contains("SECURITY") -> "PERMISSION_DENIED"
      msg.contains("ALREADY_ADVERTISING") || msg.contains("ALREADY_DISCOVERING") -> "ALREADY_ACTIVE"
      msg.contains("API_UNAVAILABLE") -> "PLAY_SERVICES_UNAVAILABLE"
      else -> "UNKNOWN_ERROR"
    }
  }
}
