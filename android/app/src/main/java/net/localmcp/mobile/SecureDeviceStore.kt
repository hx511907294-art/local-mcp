package net.localmcp.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class DeviceRecord(
    val deviceId: String,
    val alias: String,
    val origin: String,
    val publicUrl: String = "",
    val lanCandidates: List<String> = emptyList(),
    val token: String = "",
    val peerToken: String = "",
    val lastActiveAt: Long = System.currentTimeMillis(),
    val publicEndpointsJson: String = "",
    val pathStatsJson: String = "",
    val punchHintsJson: String = "",
    val lastWorkingOrigin: String = ""
) {
    fun toJson(): JSONObject {
        val lanArr = JSONArray()
        lanCandidates.forEach { lanArr.put(it) }
        return JSONObject().apply {
            put("deviceId", deviceId)
            put("alias", alias)
            put("origin", origin)
            put("publicUrl", publicUrl)
            put("lanCandidates", lanArr)
            put("token", token)
            put("peerToken", peerToken)
            put("lastActiveAt", lastActiveAt)
            if (publicEndpointsJson.isNotBlank()) put("publicEndpointsJson", publicEndpointsJson)
            if (pathStatsJson.isNotBlank()) put("pathStatsJson", pathStatsJson)
            if (punchHintsJson.isNotBlank()) put("punchHintsJson", punchHintsJson)
            if (lastWorkingOrigin.isNotBlank()) put("lastWorkingOrigin", lastWorkingOrigin)
        }
    }

    companion object {
        fun fromJson(obj: JSONObject): DeviceRecord? {
            val id = obj.optString("deviceId", "").trim()
            val rawOrigin = obj.optString("origin", "").trim()
            val origin = EndpointPolicy.normalizeOrigin(rawOrigin) ?: return null
            if (id.isEmpty()) return null
            val rawPublic = obj.optString("publicUrl", "").trim()
            val publicUrl = if (rawPublic.isNotEmpty()) EndpointPolicy.normalizeOrigin(rawPublic) ?: "" else ""
            val lanArr = obj.optJSONArray("lanCandidates")
            val lanList = mutableListOf<String>()
            if (lanArr != null) {
                for (i in 0 until lanArr.length()) {
                    val item = EndpointPolicy.normalizeOrigin(lanArr.optString(i, ""))
                    if (item != null && !lanList.contains(item)) lanList.add(item)
                }
            }
            val alias = obj.optString("alias", "").trim().ifEmpty { id }
            val rawLastWorking = obj.optString("lastWorkingOrigin", "").trim()
            val lastWorkingOrigin = if (rawLastWorking.isNotEmpty()) EndpointPolicy.normalizeOrigin(rawLastWorking) ?: "" else ""
            val pubEpJson = when {
                obj.has("publicEndpointsJson") -> obj.optString("publicEndpointsJson", "").trim()
                obj.optJSONArray("publicEndpoints") != null -> obj.optJSONArray("publicEndpoints")?.toString() ?: ""
                else -> ""
            }
            val statsJson = obj.optString("pathStatsJson", "").trim()
            val hintsJson = obj.optString("punchHintsJson", "").trim()
            return DeviceRecord(
                deviceId = id,
                alias = alias,
                origin = origin,
                publicUrl = publicUrl,
                lanCandidates = lanList,
                token = obj.optString("token", "").trim(),
                peerToken = obj.optString("peerToken", "").trim(),
                lastActiveAt = obj.optLong("lastActiveAt", System.currentTimeMillis()),
                publicEndpointsJson = pubEpJson,
                pathStatsJson = statsJson,
                punchHintsJson = hintsJson,
                lastWorkingOrigin = lastWorkingOrigin
            )
        }
    }
}

class SecureDeviceStore(context: Context) {
    private val appContext = context.applicationContext
    private val storeFile = File(appContext.filesDir, "localmcp_devices_v1.enc")
    private val lock = Any()

    private var activeDeviceId: String = ""
    private val devices = LinkedHashMap<String, DeviceRecord>()
    @Volatile
    private var cachedSecretKey: SecretKey? = null
    private var lastPersistedSignature: String = ""

    init {
        loadFromDisk()
    }

    fun listDevices(): List<DeviceRecord> = synchronized(lock) {
        devices.values.sortedByDescending { it.lastActiveAt }
    }

    fun listDevicesJson(): String = synchronized(lock) {
        val arr = JSONArray()
        devices.values.sortedByDescending { it.lastActiveAt }.forEach { arr.put(it.toJson()) }
        arr.toString()
    }

    fun getActiveDevice(): DeviceRecord? = synchronized(lock) {
        if (activeDeviceId.isNotEmpty()) {
            devices[activeDeviceId]?.let { return it }
        }
        val fallback = devices.values.maxByOrNull { it.lastActiveAt }
        if (fallback != null) {
            activeDeviceId = fallback.deviceId
        }
        return fallback
    }

    fun getActiveDeviceJson(): String {
        val active = getActiveDevice() ?: return ""
        return active.toJson().toString()
    }

    fun findDevice(deviceId: String = "", origin: String = ""): DeviceRecord? = synchronized(lock) {
        val cleanId = deviceId.trim()
        if (cleanId.isNotEmpty()) {
            devices[cleanId]?.let { return it }
        }
        val normOrigin = EndpointPolicy.normalizeOrigin(origin) ?: return null
        devices.values
            .sortedByDescending { it.lastActiveAt }
            .firstOrNull { dev ->
                dev.origin.equals(normOrigin, ignoreCase = true) ||
                    dev.publicUrl.equals(normOrigin, ignoreCase = true) ||
                    dev.lanCandidates.any { it.equals(normOrigin, ignoreCase = true) }
            }
    }

    fun upsertDevice(
        record: DeviceRecord,
        setActive: Boolean = true,
        allowAutoActivate: Boolean = true,
        preserveExistingMeta: Boolean = false
    ): DeviceRecord = synchronized(lock) {
        val existing = devices[record.deviceId]
        val mergedLan = LinkedHashSet<String>().apply {
            existing?.lanCandidates?.forEach { add(it) }
            record.lanCandidates.forEach { add(it) }
        }.toList()
        val resolvedAlias = if (preserveExistingMeta && existing != null && existing.alias.isNotBlank() && existing.alias != existing.deviceId) {
            existing.alias
        } else {
            record.alias.ifBlank { existing?.alias ?: record.deviceId }
        }
        val resolvedOrigin = if (preserveExistingMeta && existing != null && existing.origin.isNotBlank()) {
            existing.origin
        } else {
            record.origin
        }
        val resolvedLastWorkingOrigin = if (preserveExistingMeta && existing != null && existing.lastWorkingOrigin.isNotBlank()) {
            existing.lastWorkingOrigin
        } else {
            record.lastWorkingOrigin.ifBlank { existing?.lastWorkingOrigin ?: "" }
        }
        val resolvedLastActiveAt = if (preserveExistingMeta) {
            existing?.lastActiveAt ?: 0L
        } else {
            System.currentTimeMillis()
        }
        val merged = record.copy(
            alias = resolvedAlias,
            origin = resolvedOrigin,
            publicUrl = record.publicUrl.ifBlank { existing?.publicUrl ?: "" },
            lanCandidates = mergedLan,
            token = record.token.ifBlank { existing?.token ?: "" },
            peerToken = record.peerToken.ifBlank { existing?.peerToken ?: "" },
            lastActiveAt = resolvedLastActiveAt,
            publicEndpointsJson = record.publicEndpointsJson.ifBlank { existing?.publicEndpointsJson ?: "" },
            pathStatsJson = record.pathStatsJson.ifBlank { existing?.pathStatsJson ?: "" },
            punchHintsJson = record.punchHintsJson.ifBlank { existing?.punchHintsJson ?: "" },
            lastWorkingOrigin = resolvedLastWorkingOrigin
        )
        val now = System.currentTimeMillis()
        val sameAsExisting = existing != null &&
            existing.alias == merged.alias &&
            existing.origin == merged.origin &&
            existing.publicUrl == merged.publicUrl &&
            existing.lanCandidates == merged.lanCandidates &&
            existing.token == merged.token &&
            existing.peerToken == merged.peerToken &&
            existing.publicEndpointsJson == merged.publicEndpointsJson &&
            existing.pathStatsJson == merged.pathStatsJson &&
            existing.punchHintsJson == merged.punchHintsJson &&
            existing.lastWorkingOrigin == merged.lastWorkingOrigin &&
            (!setActive || activeDeviceId == merged.deviceId) &&
            (preserveExistingMeta || (now - existing.lastActiveAt) < 30_000L)
        devices[merged.deviceId] = merged
        if (setActive || (allowAutoActivate && activeDeviceId.isEmpty())) {
            activeDeviceId = merged.deviceId
        }
        if (!sameAsExisting) {
            persistToDiskLocked()
        }
        merged
    }

    fun updateDeviceEndpoints(deviceId: String, publicEndpointsJson: String, lanCandidatesJson: String = "", lastWorkingOrigin: String = ""): Boolean = synchronized(lock) {
        val targetId = deviceId.trim().ifEmpty { activeDeviceId }
        val current = devices[targetId] ?: return false
        val mergedLan = if (lanCandidatesJson.isNotBlank()) {
            try {
                val arr = JSONArray(lanCandidatesJson)
                val out = LinkedHashSet<String>()
                current.lanCandidates.forEach { out.add(it) }
                for (i in 0 until arr.length()) {
                    val norm = EndpointPolicy.normalizeOrigin(arr.optString(i, ""))
                    if (norm != null) out.add(norm)
                }
                out.toList()
            } catch (_: Exception) {
                current.lanCandidates
            }
        } else {
            current.lanCandidates
        }
        val cleanLast = if (lastWorkingOrigin.isNotBlank()) {
            EndpointPolicy.normalizeOrigin(lastWorkingOrigin) ?: current.lastWorkingOrigin
        } else {
            current.lastWorkingOrigin
        }
        val cleanPub = publicEndpointsJson.trim().ifEmpty { current.publicEndpointsJson }
        if (cleanPub == current.publicEndpointsJson && mergedLan == current.lanCandidates && cleanLast == current.lastWorkingOrigin) {
            return true
        }
        devices[targetId] = current.copy(
            publicEndpointsJson = cleanPub.take(16384),
            lanCandidates = mergedLan,
            lastWorkingOrigin = cleanLast
        )
        persistToDiskLocked()
        true
    }

    fun updateDevicePathStats(deviceId: String, pathStatsJson: String): Boolean = synchronized(lock) {
        val targetId = deviceId.trim().ifEmpty { activeDeviceId }
        val current = devices[targetId] ?: return false
        val clean = pathStatsJson.trim().take(24576)
        if (clean == current.pathStatsJson) return true
        devices[targetId] = current.copy(pathStatsJson = clean)
        persistToDiskLocked()
        true
    }

    fun updateDevicePunchHints(deviceId: String, punchHintsJson: String): Boolean = synchronized(lock) {
        val targetId = deviceId.trim().ifEmpty { activeDeviceId }
        val current = devices[targetId] ?: return false
        val clean = punchHintsJson.trim().take(8192)
        if (clean == current.punchHintsJson) return true
        devices[targetId] = current.copy(punchHintsJson = clean)
        persistToDiskLocked()
        true
    }

    fun selectDevice(deviceId: String, preferredOrigin: String = ""): DeviceRecord? = synchronized(lock) {
        val current = devices[deviceId] ?: return null
        val normalizedOrigin = if (preferredOrigin.isNotBlank()) {
            EndpointPolicy.normalizeOrigin(preferredOrigin) ?: current.origin
        } else {
            current.origin
        }
        val now = System.currentTimeMillis()
        val unchanged = activeDeviceId == deviceId &&
            current.origin == normalizedOrigin &&
            (now - current.lastActiveAt) < 30_000L
        val updated = current.copy(origin = normalizedOrigin, lastActiveAt = now)
        devices[deviceId] = updated
        activeDeviceId = deviceId
        if (!unchanged) {
            persistToDiskLocked()
        }
        updated
    }

    fun updateRenewedToken(deviceId: String, renewedToken: String): Boolean = synchronized(lock) {
        val cleanToken = renewedToken.trim()
        if (cleanToken.isEmpty()) return false
        val targetId = deviceId.trim().ifEmpty { activeDeviceId }
        val current = devices[targetId] ?: return false
        devices[targetId] = current.copy(
            token = cleanToken,
            lastActiveAt = System.currentTimeMillis()
        )
        persistToDiskLocked()
        true
    }

    fun removeDevice(deviceId: String): Boolean = synchronized(lock) {
        val removed = devices.remove(deviceId) != null
        if (removed) {
            if (activeDeviceId == deviceId) {
                activeDeviceId = devices.values.maxByOrNull { it.lastActiveAt }?.deviceId ?: ""
            }
            persistToDiskLocked()
        }
        removed
    }

    private fun getOrCreateKey(): SecretKey {
        cachedSecretKey?.let { return it }
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) {
            cachedSecretKey = existing
            return existing
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        val created = generator.generateKey()
        cachedSecretKey = created
        return created
    }

    private fun encryptPayload(plainJson: String): String {
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plainJson.toByteArray(StandardCharsets.UTF_8))
        return JSONObject().apply {
            put("v", 1)
            put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            put("ct", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
        }.toString()
    }

    private fun decryptPayload(rawEnvelope: String): String? {
        val env = JSONObject(rawEnvelope)
        if (env.optInt("v", 0) != 1) return null
        val iv = Base64.decode(env.optString("iv", ""), Base64.NO_WRAP)
        val ct = Base64.decode(env.optString("ct", ""), Base64.NO_WRAP)
        if (iv.size != 12 || ct.isEmpty()) return null
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        val plain = cipher.doFinal(ct)
        return String(plain, StandardCharsets.UTF_8)
    }

    private fun loadFromDisk() = synchronized(lock) {
        if (!storeFile.exists()) return
        try {
            val raw = storeFile.readText(StandardCharsets.UTF_8)
            val plain = decryptPayload(raw) ?: return
            val root = JSONObject(plain)
            activeDeviceId = root.optString("activeDeviceId", "")
            val arr = root.optJSONArray("devices") ?: JSONArray()
            devices.clear()
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val rec = DeviceRecord.fromJson(item) ?: continue
                devices[rec.deviceId] = rec
            }
            if (activeDeviceId.isNotEmpty() && !devices.containsKey(activeDeviceId)) {
                activeDeviceId = devices.values.maxByOrNull { it.lastActiveAt }?.deviceId ?: ""
            }
        } catch (_: Exception) {
            devices.clear()
            activeDeviceId = ""
        }
    }

    private fun persistToDiskLocked() {
        try {
            val arr = JSONArray()
            devices.values.forEach { arr.put(it.toJson()) }
            val plain = JSONObject().apply {
                put("activeDeviceId", activeDeviceId)
                put("devices", arr)
            }.toString()
            if (plain == lastPersistedSignature && storeFile.exists()) {
                return
            }
            val encrypted = encryptPayload(plain)
            val tmp = File(storeFile.parentFile, "${storeFile.name}.tmp")
            tmp.writeText(encrypted, StandardCharsets.UTF_8)
            if (!tmp.renameTo(storeFile)) {
                storeFile.writeText(encrypted, StandardCharsets.UTF_8)
                tmp.delete()
            }
            lastPersistedSignature = plain
        } catch (_: Exception) {
        }
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "localmcp_device_store_v1"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
