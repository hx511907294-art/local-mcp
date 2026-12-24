package net.localmcp.mobile.phone;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Environment;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Real shared external storage and app-private inbox implementation for phone_files. */
final class PhoneFiles {
    private static final String ERR_STORAGE_PERMISSION = "STORAGE_PERMISSION_REQUIRED";
    private static final String ERR_READONLY = "READONLY_MODE";
    static final long MAX_STAT_HASH_BYTES = 4L * 1024L * 1024L;

    private PhoneFiles() {}

    static JSONObject dispatch(Context ctx, PhoneAccessibilityService ax, JSONObject p) throws BridgeException {
        if (ctx == null) {
            throw error("internal_error", "Context is unavailable.");
        }
        JSONObject params = p == null ? new JSONObject() : p;
        String rawOp = params.optString("action", "");
        String op = FileRules.normalizeOp(rawOp);
        if (op.isEmpty()) {
            throw error("invalid_args", "action is required (list, get, read, stat, write, mkdir, delete, copy).");
        }
        boolean readOnlyOp = FileRules.isReadOnlyOp(op);
        if (!readOnlyOp && "readonly".equals(TunnelEnvHelper.getPermission(ctx))) {
            throw guardedError(ERR_READONLY, "phone_files action '" + op + "' is blocked in readonly mode.");
        }

        String location;
        try {
            location = FileRules.normalizeLocation(params.optString("location", FileRules.LOC_INBOX));
        } catch (IllegalArgumentException e) {
            throw error("invalid_location", e.getMessage());
        }

        boolean needsStorageWrite = !readOnlyOp && FileRules.LOC_STORAGE.equals(location);
        if (FileRules.LOC_STORAGE.equals(location)) {
            ensureStorageAccess(ctx, needsStorageWrite);
        }

        try {
            File rootDir = resolveRoot(ctx, location);
            switch (op) {
                case "list":
                    return handleList(ctx, location, rootDir, params);
                case "stat":
                    return handleStat(ctx, location, rootDir, params);
                case "get":
                case "read":
                    return handleRead(ctx, location, rootDir, params);
                case "write":
                    return handleWrite(location, rootDir, params);
                case "mkdir":
                    return handleMkdir(location, rootDir, params);
                case "delete":
                    return handleDelete(location, rootDir, params);
                case "copy":
                    return handleCopy(ctx, location, rootDir, params);
                default:
                    throw error("invalid_args", "Unsupported phone_files action '" + rawOp + "'.");
            }
        } catch (BridgeException e) {
            throw e;
        } catch (SecurityException e) {
            throw guardedError("path_outside_root", e.getMessage() == null ? "Path escapes allowed root." : e.getMessage());
        } catch (IllegalArgumentException e) {
            throw error("invalid_path", e.getMessage() == null ? "Invalid path." : e.getMessage());
        } catch (IOException e) {
            throw error("io_error", e.getMessage() == null ? "File I/O failed." : e.getMessage());
        } catch (Exception e) {
            throw error("internal_error", String.valueOf(e.getMessage()));
        }
    }

    private static void ensureStorageAccess(Context ctx, boolean needWrite) throws BridgeException {
        if (!MobileNodeManager.isStoragePermissionGranted(ctx)) {
            throw guardedError(
                ERR_STORAGE_PERMISSION,
                "All Files Access permission is required to access shared storage. Grant it in LocalMCP -> Connect -> This Phone -> Permissions & Status."
            );
        }
        if (needWrite && Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
                throw guardedError(
                    ERR_STORAGE_PERMISSION,
                    "Storage write permission is required on Android 10 and lower. Grant it in LocalMCP -> Connect -> This Phone -> Permissions & Status."
                );
            }
        }
    }

    private static File resolveRoot(Context ctx, String location) throws IOException, BridgeException {
        if (FileRules.LOC_STORAGE.equals(location)) {
            File ext = Environment.getExternalStorageDirectory();
            if (ext == null) {
                throw error("storage_unavailable", "Shared external storage directory is unavailable.");
            }
            return ext.getCanonicalFile();
        }
        return FileTransferStore.shared().resolveInboxRoot(ctx).getCanonicalFile();
    }

    private static File resolveInboxTransferFile(Context ctx, String fileId) throws IOException, BridgeException {
        FileTransferStore.Entry entry = FileTransferStore.shared().get(fileId);
        if (entry == null || entry.file == null || !entry.file.exists()) {
            throw error("not_found", "Transfer file_id not found or expired.");
        }
        File canonical = entry.file.getCanonicalFile();
        File filesRoot = ctx.getFilesDir().getCanonicalFile();
        File cacheRoot = ctx.getCacheDir().getCanonicalFile();
        if (!FileRules.isWithinRoot(filesRoot, canonical) && !FileRules.isWithinRoot(cacheRoot, canonical)) {
            throw guardedError("path_outside_root", "Transfer file escapes app-private storage.");
        }
        return canonical;
    }

    private static JSONObject handleList(Context ctx, String location, File rootDir, JSONObject p) throws Exception {
        String rawPath = p.optString("path", "");
        File target = FileRules.resolveJailedFile(rootDir, rawPath);
        if (!target.exists()) {
            throw error("not_found", "Directory not found: " + rawPath);
        }
        if (!target.isDirectory()) {
            throw error("not_a_directory", "Path is not a directory: " + rawPath);
        }
        boolean recursive = p.optBoolean("recursive", false);
        int limit = FileRules.clampListLimit(p.optInt("limit", FileRules.DEFAULT_LIST_LIMIT));
        JSONArray entries = new JSONArray();
        boolean[] truncated = new boolean[]{false};
        collectEntries(rootDir, target, recursive, limit, entries, truncated);

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("location", location);
        out.put("path", FileRules.relativize(rootDir, target));
        out.put("entries", entries);
        out.put("count", entries.length());
        out.put("truncated", truncated[0]);
        if (FileRules.LOC_INBOX.equals(location) && FileRules.validateRelativePath(rawPath).isEmpty()) {
            JSONArray transfers = new JSONArray();
            for (FileTransferStore.Entry e : FileTransferStore.shared().listActive()) {
                JSONObject item = new JSONObject();
                item.put("file_id", e.fileId);
                item.put("name", e.name);
                item.put("mime_type", e.mimeType);
                item.put("size", e.file.length());
                item.put("expires_at_ms", e.expiresAtMs);
                transfers.put(item);
            }
            if (transfers.length() > 0) {
                out.put("transfers", transfers);
            }
        }
        return out;
    }

    private static void collectEntries(
        File canonicalRoot,
        File dir,
        boolean recursive,
        int limit,
        JSONArray out,
        boolean[] truncated
    ) throws Exception {
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        Arrays.sort(children, new Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                boolean ad = a.isDirectory();
                boolean bd = b.isDirectory();
                if (ad != bd) {
                    return ad ? -1 : 1;
                }
                return a.getName().toLowerCase(Locale.ROOT).compareTo(b.getName().toLowerCase(Locale.ROOT));
            }
        });
        for (File child : children) {
            if (out.length() >= limit) {
                truncated[0] = true;
                return;
            }
            boolean isSymlink = Files.isSymbolicLink(child.toPath());
            boolean isDir = !isSymlink && child.isDirectory();
            JSONObject item = new JSONObject();
            item.put("name", child.getName());
            item.put("path", FileRules.relativize(canonicalRoot, child));
            item.put("is_dir", isDir);
            item.put("is_symlink", isSymlink);
            item.put("size", isDir ? 0L : child.length());
            item.put("modified_ms", child.lastModified());
            out.put(item);
            if (recursive && isDir) {
                File canonicalChild = child.getCanonicalFile();
                if (FileRules.isWithinRoot(canonicalRoot, canonicalChild)) {
                    collectEntries(canonicalRoot, canonicalChild, true, limit, out, truncated);
                    if (truncated[0]) {
                        return;
                    }
                }
            }
        }
    }

    private static JSONObject handleStat(Context ctx, String location, File rootDir, JSONObject p) throws Exception {
        String fileId = p.optString("file_id", "").trim();
        File target;
        String relPath;
        if (!fileId.isEmpty() && FileRules.LOC_INBOX.equals(location)) {
            target = resolveInboxTransferFile(ctx, fileId);
            relPath = target.getName();
        } else {
            target = FileRules.resolveJailedFile(rootDir, p.optString("path", ""));
            relPath = FileRules.relativize(rootDir, target);
        }
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("location", location);
        out.put("path", relPath);
        boolean isSymlink = Files.isSymbolicLink(target.toPath());
        boolean exists = target.exists();
        boolean isFile = target.isFile();
        long size = exists && isFile ? target.length() : 0L;
        out.put("exists", exists);
        out.put("is_dir", target.isDirectory());
        out.put("is_file", isFile);
        out.put("is_symlink", isSymlink);
        out.put("size", size);
        out.put("modified_ms", exists ? target.lastModified() : 0L);
        out.put("can_read", target.canRead());
        out.put("can_write", target.canWrite());
        if (exists && isFile && !isSymlink && size <= MAX_STAT_HASH_BYTES && target.canRead()) {
            out.put("sha256", sha256File(target));
        }
        return out;
    }

    private static JSONObject handleRead(Context ctx, String location, File rootDir, JSONObject p) throws Exception {
        String fileId = p.optString("file_id", "").trim();
        File target;
        String relPath;
        if (!fileId.isEmpty() && FileRules.LOC_INBOX.equals(location)) {
            target = resolveInboxTransferFile(ctx, fileId);
            relPath = target.getName();
        } else {
            String rawPath = p.optString("path", "");
            if (rawPath.trim().isEmpty()) {
                throw error("invalid_args", "path (or inbox file_id) is required for read/get.");
            }
            target = FileRules.resolveJailedFile(rootDir, rawPath);
            relPath = FileRules.relativize(rootDir, target);
        }
        if (!target.exists()) {
            throw error("not_found", "File not found: " + relPath);
        }
        if (target.isDirectory()) {
            throw error("is_a_directory", "Path is a directory; use action='list'.");
        }
        long fileSize = target.length();
        long offset = Math.max(0L, p.optLong("offset", 0L));
        int requestedMax = p.has("max_bytes") ? p.optInt("max_bytes", FileRules.MAX_READ_BYTES) : FileRules.MAX_READ_BYTES;
        int maxBytes = FileRules.clampReadBytes(requestedMax);
        if (offset > fileSize) {
            offset = fileSize;
        }
        long remaining = Math.max(0L, fileSize - offset);
        int toRead = (int) Math.min(remaining, maxBytes);
        byte[] buf = new byte[toRead];
        int totalRead = 0;
        if (toRead > 0) {
            try (RandomAccessFile raf = new RandomAccessFile(target, "r")) {
                raf.seek(offset);
                while (totalRead < toRead) {
                    int n = raf.read(buf, totalRead, toRead - totalRead);
                    if (n < 0) {
                        break;
                    }
                    totalRead += n;
                }
            }
        }
        byte[] actual = totalRead == buf.length ? buf : Arrays.copyOf(buf, totalRead);
        boolean truncated = (offset + totalRead) < fileSize;
        String encReq = p.optString("encoding", "").trim().toLowerCase(Locale.ROOT);
        boolean useBase64;
        if ("base64".equals(encReq)) {
            useBase64 = true;
        } else if ("utf8".equals(encReq) || "utf-8".equals(encReq) || "text".equals(encReq)) {
            useBase64 = false;
        } else {
            useBase64 = FileRules.looksBinary(actual, actual.length);
        }

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("location", location);
        out.put("path", relPath);
        out.put("size", fileSize);
        out.put("offset", offset);
        out.put("bytes_read", actual.length);
        out.put("truncated", truncated);
        out.put("max_read_bytes", FileRules.MAX_READ_BYTES);
        if (truncated) {
            out.put("next_offset", offset + actual.length);
        }
        if (useBase64) {
            out.put("encoding", "base64");
            out.put("content", Base64.encodeToString(actual, Base64.NO_WRAP));
        } else {
            out.put("encoding", "utf8");
            out.put("content", new String(actual, StandardCharsets.UTF_8));
        }
        return out;
    }

    private static JSONObject handleWrite(String location, File rootDir, JSONObject p) throws Exception {
        String rawPath = p.has("path") && !p.optString("path", "").trim().isEmpty()
            ? p.optString("path", "")
            : p.optString("destination", "");
        if (rawPath.trim().isEmpty()) {
            throw error("invalid_args", "path (or destination) is required for write.");
        }
        File target = FileRules.resolveJailedFile(rootDir, rawPath);
        if (target.equals(rootDir)) {
            throw error("invalid_path", "Cannot write directly to storage root.");
        }
        if (target.exists() && target.isDirectory()) {
            throw error("is_a_directory", "Target path is an existing directory.");
        }
        boolean append = p.optBoolean("append", false);
        boolean overwrite = p.optBoolean("overwrite", true);
        if (!append && !overwrite && target.exists()) {
            throw error("already_exists", "Target file already exists and overwrite is false.");
        }
        String content = p.optString("content", "");
        String enc = p.optString("encoding", "utf8").trim().toLowerCase(Locale.ROOT);
        byte[] bytes;
        if ("base64".equals(enc)) {
            try {
                bytes = Base64.decode(content, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                throw error("invalid_base64", "Invalid base64 payload.");
            }
        } else if (enc.isEmpty() || "utf8".equals(enc) || "utf-8".equals(enc) || "text".equals(enc)) {
            bytes = content.getBytes(StandardCharsets.UTF_8);
        } else {
            throw error("invalid_args", "Unsupported encoding '" + enc + "'. Use 'utf8' or 'base64'.");
        }
        if (bytes.length > FileRules.MAX_WRITE_BYTES) {
            throw error("payload_too_large", "Write payload exceeds 4 MB limit.");
        }
        File parent = target.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw error("io_error", "Failed to create parent directories.");
        }
        if (parent != null) {
            File canonicalParent = parent.getCanonicalFile();
            if (!FileRules.isWithinRoot(rootDir, canonicalParent)) {
                throw guardedError("path_outside_root", "Parent directory escapes allowed root.");
            }
        }
        String chunkSha = sha256Bytes(bytes);
        try (FileOutputStream fos = new FileOutputStream(target, append)) {
            fos.write(bytes);
        }
        long finalSize = target.length();
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("outcome", BridgeException.SENT);
        out.put("location", location);
        out.put("path", FileRules.relativize(rootDir, target));
        out.put("bytes_written", bytes.length);
        out.put("size", finalSize);
        out.put("chunk_sha256", chunkSha);
        if (!append) {
            out.put("sha256", chunkSha);
        } else if (finalSize <= MAX_STAT_HASH_BYTES && target.canRead()) {
            out.put("sha256", sha256File(target));
        }
        return out;
    }

    static String sha256Bytes(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(data == null ? new byte[0] : data);
        return toHex(digest);
    }

    static String sha256File(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[16 * 1024];
        try (FileInputStream fis = new FileInputStream(file)) {
            int n;
            while ((n = fis.read(buf)) >= 0) {
                if (n > 0) md.update(buf, 0, n);
            }
        }
        return toHex(md.digest());
    }

    private static String toHex(byte[] bytes) {
        char[] digits = "0123456789abcdef".toCharArray();
        char[] hex = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xff;
            hex[i * 2] = digits[v >>> 4];
            hex[i * 2 + 1] = digits[v & 0x0f];
        }
        return new String(hex);
    }

    private static JSONObject handleMkdir(String location, File rootDir, JSONObject p) throws Exception {
        String rawPath = p.has("path") && !p.optString("path", "").trim().isEmpty()
            ? p.optString("path", "")
            : p.optString("destination", "");
        File target = FileRules.resolveJailedFile(rootDir, rawPath);
        if (target.exists() && !target.isDirectory()) {
            throw error("already_exists", "A file already exists at that path.");
        }
        boolean created = false;
        if (!target.exists()) {
            created = target.mkdirs();
            if (!created) {
                throw error("io_error", "Failed to create directory.");
            }
        }
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("outcome", BridgeException.SENT);
        out.put("location", location);
        out.put("path", FileRules.relativize(rootDir, target));
        out.put("created", created);
        return out;
    }

    private static JSONObject handleDelete(String location, File rootDir, JSONObject p) throws Exception {
        String rawPath = p.optString("path", "");
        File target = FileRules.resolveJailedEntryForDelete(rootDir, rawPath);
        if (!target.exists() && !Files.isSymbolicLink(target.toPath())) {
            throw error("not_found", "Path not found: " + rawPath);
        }
        boolean recursive = p.optBoolean("recursive", false);
        boolean isSymlink = Files.isSymbolicLink(target.toPath());
        if (!isSymlink && target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null && children.length > 0 && !recursive) {
                throw error("not_empty", "Directory is not empty; pass recursive=true to delete it.");
            }
        }
        int deletedCount = deleteNoFollow(target);
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("outcome", BridgeException.SENT);
        out.put("location", location);
        out.put("path", FileRules.relativize(rootDir, target));
        out.put("deleted", deletedCount > 0);
        out.put("deleted_count", deletedCount);
        return out;
    }

    private static int deleteNoFollow(File target) throws IOException {
        if (!Files.isSymbolicLink(target.toPath()) && target.isDirectory()) {
            File[] children = target.listFiles();
            int count = 0;
            if (children != null) {
                for (File child : children) {
                    count += deleteNoFollow(child);
                }
            }
            if (!target.delete()) {
                throw new IOException("Failed to delete directory: " + target.getName());
            }
            return count + 1;
        }
        if (!target.delete()) {
            throw new IOException("Failed to delete entry: " + target.getName());
        }
        return 1;
    }

    private static JSONObject handleCopy(Context ctx, String srcLocation, File srcRoot, JSONObject p) throws Exception {
        String fileId = p.optString("file_id", "").trim();
        String rawSrcPath = p.optString("path", "");
        String rawDest = p.optString("destination", "");
        if (rawDest.trim().isEmpty()) {
            throw error("invalid_args", "destination is required for copy.");
        }
        String destLocation = FileRules.normalizeLocation(p.optString("destination_location", srcLocation));
        if (FileRules.LOC_STORAGE.equals(destLocation)) {
            ensureStorageAccess(ctx, true);
        }
        File destRoot = resolveRoot(ctx, destLocation);
        File srcFile = (!fileId.isEmpty() && FileRules.LOC_INBOX.equals(srcLocation))
            ? resolveInboxTransferFile(ctx, fileId)
            : FileRules.resolveJailedFile(srcRoot, rawSrcPath);
        if (!srcFile.exists() || !srcFile.isFile()) {
            throw error("not_found", "Source file not found.");
        }
        File destFile = FileRules.resolveJailedFile(destRoot, rawDest);
        if (destFile.equals(destRoot) || (destFile.exists() && destFile.isDirectory())) {
            throw error("invalid_path", "Destination must be a file path.");
        }
        boolean overwrite = p.optBoolean("overwrite", true);
        if (!overwrite && destFile.exists()) {
            throw error("already_exists", "Destination file already exists.");
        }
        File parent = destFile.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw error("io_error", "Failed to create destination parent directory.");
        }
        long copied = copyStreamBounded(srcFile, destFile);
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("outcome", BridgeException.SENT);
        out.put("location", destLocation);
        out.put("path", FileRules.relativize(destRoot, destFile));
        out.put("bytes_written", copied);
        return out;
    }

    private static long copyStreamBounded(File src, File dst) throws IOException {
        byte[] buf = new byte[16 * 1024];
        long total = 0L;
        try (FileInputStream fis = new FileInputStream(src);
             FileOutputStream fos = new FileOutputStream(dst, false)) {
            int n;
            while ((n = fis.read(buf)) >= 0) {
                total += n;
                if (total > FileRules.MAX_WRITE_BYTES) {
                    throw new IOException("Copy payload exceeds 4 MB limit.");
                }
                fos.write(buf, 0, n);
            }
        }
        return total;
    }

    private static BridgeException error(String code, String message) {
        return BridgeException.notSent(code, message).put("ok", false);
    }

    private static BridgeException guardedError(String code, String message) {
        return BridgeException.guarded(code, message).put("ok", false);
    }
}
