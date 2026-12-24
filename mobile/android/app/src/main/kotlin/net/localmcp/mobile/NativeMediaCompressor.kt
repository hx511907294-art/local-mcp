package net.localmcp.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Off-main-thread native media compression engine:
 * - Images: Two-pass BitmapFactory subsampling + WebP lossy (API 30+) / JPEG fallback.
 * - Videos: AndroidX Media3 hardware H.264/AAC transcoder (async MediaCodec threads).
 * - PDFs: Streaming page-by-page PdfRenderer -> JPEG -> PdfDocument with immediate bitmap recycling.
 */
class NativeMediaCompressor(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var activeTransformer: Transformer? = null

    fun compressImage(
        inputPath: String,
        outputPath: String,
        maxLongEdge: Int,
        quality: Int,
        onComplete: (Map<String, Any?>) -> Unit,
    ) {
        scope.launch {
            val started = SystemClock.elapsedRealtime()
            val result = runCatching {
                val inFile = File(inputPath)
                if (!inFile.exists() || !inFile.isFile) {
                    throw IllegalArgumentException("Input image not found: $inputPath")
                }
                val origBytes = inFile.length()
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(inputPath, bounds)
                val srcW = bounds.outWidth
                val srcH = bounds.outHeight
                if (srcW <= 0 || srcH <= 0) {
                    return@runCatching mapOf(
                        "compressed" to false,
                        "outputPath" to inputPath,
                        "mimeType" to "application/octet-stream",
                        "originalBytes" to origBytes,
                        "finalBytes" to origBytes,
                        "width" to 0,
                        "height" to 0,
                        "durationMs" to (SystemClock.elapsedRealtime() - started),
                    )
                }

                var sampleSize = 1
                val srcLong = max(srcW, srcH)
                val targetEdge = max(320, maxLongEdge)
                while (srcLong / (sampleSize * 2) >= targetEdge) {
                    sampleSize *= 2
                }

                val decodeOpts = BitmapFactory.Options().apply {
                    inSampleSize = sampleSize
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                val decoded = BitmapFactory.decodeFile(inputPath, decodeOpts)
                    ?: throw IllegalStateException("Failed to decode image")

                var scaled: Bitmap? = null
                try {
                    val curW = decoded.width
                    val curH = decoded.height
                    val curLong = max(curW, curH)
                    val targetBitmap = if (curLong > targetEdge) {
                        val ratio = targetEdge.toFloat() / curLong.toFloat()
                        val dstW = max(1, (curW * ratio).roundToInt())
                        val dstH = max(1, (curH * ratio).roundToInt())
                        Bitmap.createScaledBitmap(decoded, dstW, dstH, true).also { scaled = it }
                    } else {
                        decoded
                    }

                    val outFile = File(outputPath)
                    outFile.parentFile?.mkdirs()
                    val useWebp = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                    val format = if (useWebp) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.JPEG
                    val mime = if (useWebp) "image/webp" else "image/jpeg"
                    val clampedQuality = quality.coerceIn(40, 95)

                    FileOutputStream(outFile).use { fos ->
                        val ok = targetBitmap.compress(format, clampedQuality, fos)
                        if (!ok) throw IllegalStateException("Bitmap compression returned false")
                    }

                    val finalBytes = outFile.length()
                    if (finalBytes <= 0L || finalBytes >= origBytes) {
                        runCatching { outFile.delete() }
                        mapOf(
                            "compressed" to false,
                            "outputPath" to inputPath,
                            "mimeType" to mime,
                            "originalBytes" to origBytes,
                            "finalBytes" to origBytes,
                            "width" to srcW,
                            "height" to srcH,
                            "durationMs" to (SystemClock.elapsedRealtime() - started),
                        )
                    } else {
                        mapOf(
                            "compressed" to true,
                            "outputPath" to outFile.absolutePath,
                            "mimeType" to mime,
                            "originalBytes" to origBytes,
                            "finalBytes" to finalBytes,
                            "width" to targetBitmap.width,
                            "height" to targetBitmap.height,
                            "durationMs" to (SystemClock.elapsedRealtime() - started),
                        )
                    }
                } finally {
                    scaled?.let { if (!it.isRecycled) it.recycle() }
                    if (!decoded.isRecycled) decoded.recycle()
                }
            }.getOrElse { err ->
                val orig = runCatching { File(inputPath).length() }.getOrDefault(0L)
                mapOf(
                    "compressed" to false,
                    "outputPath" to inputPath,
                    "mimeType" to "application/octet-stream",
                    "originalBytes" to orig,
                    "finalBytes" to orig,
                    "error" to (err.message ?: err.javaClass.simpleName),
                    "durationMs" to (SystemClock.elapsedRealtime() - started),
                )
            }
            withContext(Dispatchers.Main) {
                onComplete(result)
            }
        }
    }

    @OptIn(UnstableApi::class)
    fun compressVideo(
        inputPath: String,
        outputPath: String,
        maxHeight: Int,
        onComplete: (Map<String, Any?>) -> Unit,
    ) {
        val inFile = File(inputPath)
        val origBytes = if (inFile.exists()) inFile.length() else 0L
        if (!inFile.exists() || !inFile.isFile) {
            onComplete(
                mapOf(
                    "compressed" to false,
                    "outputPath" to inputPath,
                    "mimeType" to "video/mp4",
                    "originalBytes" to origBytes,
                    "finalBytes" to origBytes,
                    "error" to "Input video not found",
                    "durationMs" to 0L,
                )
            )
            return
        }

        val outFile = File(outputPath)
        outFile.parentFile?.mkdirs()
        if (outFile.exists()) {
            runCatching { outFile.delete() }
        }
        val started = SystemClock.elapsedRealtime()
        var replied = false

        fun finishOnce(payload: Map<String, Any?>) {
            if (replied) return
            replied = true
            activeTransformer = null
            onComplete(payload)
        }

        mainHandler.post {
            runCatching {
                val safeHeight = maxHeight.coerceIn(360, 1080)
                val videoEffects: List<Effect> = listOf(Presentation.createForHeight(safeHeight))
                val mediaItem = MediaItem.fromUri(Uri.fromFile(inFile))
                val edited = EditedMediaItem.Builder(mediaItem)
                    .setEffects(Effects(emptyList(), videoEffects))
                    .build()

                val encoderFactory = DefaultEncoderFactory.Builder(context)
                    .setRequestedVideoEncoderSettings(
                        VideoEncoderSettings.Builder()
                            .setBitrate(2_200_000)
                            .build()
                    )
                    .build()

                val transformer = Transformer.Builder(context)
                    .setEncoderFactory(encoderFactory)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            val elapsed = SystemClock.elapsedRealtime() - started
                            val finalBytes = if (outFile.exists()) outFile.length() else 0L
                            if (finalBytes <= 0L || finalBytes >= origBytes) {
                                runCatching { outFile.delete() }
                                finishOnce(
                                    mapOf(
                                        "compressed" to false,
                                        "outputPath" to inputPath,
                                        "mimeType" to "video/mp4",
                                        "originalBytes" to origBytes,
                                        "finalBytes" to origBytes,
                                        "durationMs" to elapsed,
                                        "skippedReason" to "output_not_smaller",
                                    )
                                )
                            } else {
                                finishOnce(
                                    mapOf(
                                        "compressed" to true,
                                        "outputPath" to outFile.absolutePath,
                                        "mimeType" to "video/mp4",
                                        "originalBytes" to origBytes,
                                        "finalBytes" to finalBytes,
                                        "durationMs" to elapsed,
                                        "averageVideoBitrate" to exportResult.averageVideoBitrate,
                                    )
                                )
                            }
                        }

                        override fun onError(
                            composition: Composition,
                            exportResult: ExportResult,
                            exportException: ExportException,
                        ) {
                            runCatching { outFile.delete() }
                            finishOnce(
                                mapOf(
                                    "compressed" to false,
                                    "outputPath" to inputPath,
                                    "mimeType" to "video/mp4",
                                    "originalBytes" to origBytes,
                                    "finalBytes" to origBytes,
                                    "durationMs" to (SystemClock.elapsedRealtime() - started),
                                    "error" to (exportException.message ?: exportException.errorCodeName),
                                )
                            )
                        }
                    })
                    .build()

                activeTransformer = transformer
                transformer.start(edited, outFile.absolutePath)
            }.onFailure { err ->
                runCatching { outFile.delete() }
                finishOnce(
                    mapOf(
                        "compressed" to false,
                        "outputPath" to inputPath,
                        "mimeType" to "video/mp4",
                        "originalBytes" to origBytes,
                        "finalBytes" to origBytes,
                        "durationMs" to (SystemClock.elapsedRealtime() - started),
                        "error" to (err.message ?: err.javaClass.simpleName),
                    )
                )
            }
        }
    }

    fun cancelVideoCompression() {
        mainHandler.post {
            runCatching { activeTransformer?.cancel() }
            activeTransformer = null
        }
    }

    fun compressPdf(
        inputPath: String,
        outputPath: String,
        dpi: Int,
        jpegQuality: Int,
        maxLongEdge: Int,
        force: Boolean,
        onComplete: (Map<String, Any?>) -> Unit,
    ) {
        scope.launch {
            val started = SystemClock.elapsedRealtime()
            val result = runCatching {
                val inFile = File(inputPath)
                if (!inFile.exists() || !inFile.isFile) {
                    throw IllegalArgumentException("Input PDF not found: $inputPath")
                }
                val origBytes = inFile.length()
                val outFile = File(outputPath)
                outFile.parentFile?.mkdirs()
                val pfd = ParcelFileDescriptor.open(inFile, ParcelFileDescriptor.MODE_READ_ONLY)
                var pageCount = 0
                try {
                    var skippedPayload: Map<String, Any?>? = null
                    PdfRenderer(pfd).use { renderer ->
                        pageCount = renderer.pageCount
                        val avgPerPage = if (pageCount > 0) origBytes / pageCount else 0L
                        if (pageCount <= 0 || (!force && (origBytes < 5L * 1024L * 1024L || avgPerPage < 153_600L))) {
                            skippedPayload = mapOf(
                                "compressed" to false,
                                "skippedReason" to "already_compact_or_vector",
                                "outputPath" to inputPath,
                                "mimeType" to "application/pdf",
                                "pageCount" to pageCount,
                                "originalBytes" to origBytes,
                                "finalBytes" to origBytes,
                                "durationMs" to (SystemClock.elapsedRealtime() - started),
                            )
                            return@use
                        }

                        val scale = dpi.coerceIn(96, 216).toFloat() / 72f
                        val clampedLong = max(720, maxLongEdge)
                        val quality = jpegQuality.coerceIn(45, 90)
                        val baos = ByteArrayOutputStream(256 * 1024)
                        val totalObjs = 2 + pageCount * 3
                        val offsets = LongArray(totalObjs + 1)
                        val kids = ArrayList<String>(pageCount)
                        var offset = 0L

                        BufferedOutputStream(FileOutputStream(outFile), 64 * 1024).use { bos ->
                            fun writeAscii(s: String) {
                                val b = s.toByteArray(Charsets.ISO_8859_1)
                                bos.write(b)
                                offset += b.size
                            }

                            fun writeBytes(b: ByteArray) {
                                bos.write(b)
                                offset += b.size
                            }

                            writeAscii("%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n")
                            for (i in 0 until pageCount) {
                                val imgObjId = 3 + i * 3
                                val contentObjId = 4 + i * 3
                                val pageObjId = 5 + i * 3
                                kids.add("$pageObjId 0 R")

                                var pageW = 595
                                var pageH = 842
                                var bmpW = 1
                                var bmpH = 1
                                val jpgBytes: ByteArray = renderer.openPage(i).use { page ->
                                    pageW = page.width
                                    pageH = page.height
                                    val rawW = (pageW * scale).roundToInt()
                                    val rawH = (pageH * scale).roundToInt()
                                    val curLong = max(rawW, rawH)
                                    val fitRatio = if (curLong > clampedLong) clampedLong.toFloat() / curLong.toFloat() else 1f
                                    bmpW = max(1, (rawW * fitRatio).roundToInt())
                                    bmpH = max(1, (rawH * fitRatio).roundToInt())

                                    val rendered = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
                                    try {
                                        rendered.eraseColor(Color.WHITE)
                                        page.render(rendered, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                                        baos.reset()
                                        rendered.compress(Bitmap.CompressFormat.JPEG, quality, baos)
                                        baos.toByteArray()
                                    } finally {
                                        if (!rendered.isRecycled) rendered.recycle()
                                    }
                                }

                                offsets[imgObjId] = offset
                                writeAscii(
                                    "$imgObjId 0 obj\n<< /Type /XObject /Subtype /Image " +
                                        "/Width $bmpW /Height $bmpH /ColorSpace /DeviceRGB " +
                                        "/BitsPerComponent 8 /Filter /DCTDecode /Length ${jpgBytes.size} >>\nstream\n"
                                )
                                writeBytes(jpgBytes)
                                writeAscii("\nendstream\nendobj\n")

                                val cmd = "q $pageW 0 0 $pageH 0 0 cm /Im0 Do Q\n"
                                offsets[contentObjId] = offset
                                writeAscii("$contentObjId 0 obj\n<< /Length ${cmd.length} >>\nstream\n${cmd}endstream\nendobj\n")

                                offsets[pageObjId] = offset
                                writeAscii(
                                    "$pageObjId 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 $pageW $pageH] " +
                                        "/Resources << /XObject << /Im0 $imgObjId 0 R >> >> /Contents $contentObjId 0 R >>\nendobj\n"
                                )
                            }

                            offsets[1] = offset
                            writeAscii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
                            offsets[2] = offset
                            writeAscii("2 0 obj\n<< /Type /Pages /Count $pageCount /Kids [${kids.joinToString(" ")}] >>\nendobj\n")

                            val xrefPos = offset
                            writeAscii("xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n")
                            for (objId in 1..totalObjs) {
                                writeAscii(String.format(java.util.Locale.US, "%010d 00000 n \n", offsets[objId]))
                            }
                            writeAscii("trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n$xrefPos\n%%EOF\n")
                            bos.flush()
                        }
                    }

                    skippedPayload?.let { return@runCatching it }

                    // Verify generated PDF opens cleanly and retains all pages
                    ParcelFileDescriptor.open(outFile, ParcelFileDescriptor.MODE_READ_ONLY).use { checkPfd ->
                        PdfRenderer(checkPfd).use { checkRenderer ->
                            if (checkRenderer.pageCount != pageCount) {
                                throw IllegalStateException("Compressed PDF page count mismatch: ${checkRenderer.pageCount} != $pageCount")
                            }
                        }
                    }

                    val finalBytes = outFile.length()
                    if (finalBytes <= 0L || finalBytes >= (origBytes * 0.92).toLong()) {
                        runCatching { outFile.delete() }
                        mapOf(
                            "compressed" to false,
                            "skippedReason" to "reduction_below_threshold",
                            "outputPath" to inputPath,
                            "mimeType" to "application/pdf",
                            "pageCount" to pageCount,
                            "originalBytes" to origBytes,
                            "finalBytes" to origBytes,
                            "durationMs" to (SystemClock.elapsedRealtime() - started),
                        )
                    } else {
                        mapOf(
                            "compressed" to true,
                            "outputPath" to outFile.absolutePath,
                            "mimeType" to "application/pdf",
                            "pageCount" to pageCount,
                            "originalBytes" to origBytes,
                            "finalBytes" to finalBytes,
                            "durationMs" to (SystemClock.elapsedRealtime() - started),
                        )
                    }
                } finally {
                    runCatching { pfd.close() }
                }
            }.getOrElse { err ->
                val orig = runCatching { File(inputPath).length() }.getOrDefault(0L)
                mapOf(
                    "compressed" to false,
                    "outputPath" to inputPath,
                    "mimeType" to "application/pdf",
                    "originalBytes" to orig,
                    "finalBytes" to orig,
                    "error" to (err.message ?: err.javaClass.simpleName),
                    "durationMs" to (SystemClock.elapsedRealtime() - started),
                )
            }
            withContext(Dispatchers.Main) {
                onComplete(result)
            }
        }
    }

    fun getExternalCachePath(): String {
        val dir = context.externalCacheDir ?: context.cacheDir
        if (!dir.exists()) dir.mkdirs()
        return dir.absolutePath
    }

    fun dispose() {
        cancelVideoCompression()
        scope.cancel()
    }
}
