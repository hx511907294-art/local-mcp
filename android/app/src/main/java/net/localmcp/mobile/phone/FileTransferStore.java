package net.localmcp.mobile.phone;

import android.content.Context;
import java.io.File;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** App-private inbox directory and transient transfer index for phone_files. */
final class FileTransferStore {
    static final long DEFAULT_TTL_MS = 15L * 60L * 1000L;
    private static final FileTransferStore INSTANCE = new FileTransferStore();

    static final class Entry {
        final String fileId;
        final File file;
        final String name;
        final String mimeType;
        final long expiresAtMs;

        Entry(String fileId, File file, String name, String mimeType, long expiresAtMs) {
            this.fileId = fileId;
            this.file = file;
            this.name = name;
            this.mimeType = mimeType;
            this.expiresAtMs = expiresAtMs;
        }
    }

    private final Map<String, Entry> entries = new LinkedHashMap<>();

    private FileTransferStore() {}

    static FileTransferStore shared() {
        return INSTANCE;
    }

    File resolveInboxRoot(Context ctx) {
        File dir = new File(ctx.getFilesDir(), "file_inbox");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    synchronized void put(String fileId, File file, String name, String mimeType, long ttlMs) {
        if (fileId == null || fileId.trim().isEmpty() || file == null) {
            return;
        }
        pruneExpiredLocked(System.currentTimeMillis());
        long effectiveTtl = ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS;
        entries.put(
            fileId.trim(),
            new Entry(
                fileId.trim(),
                file,
                name == null ? file.getName() : name,
                mimeType == null ? "application/octet-stream" : mimeType,
                System.currentTimeMillis() + effectiveTtl
            )
        );
    }

    synchronized Entry get(String fileId) {
        if (fileId == null || fileId.trim().isEmpty()) {
            return null;
        }
        pruneExpiredLocked(System.currentTimeMillis());
        return entries.get(fileId.trim());
    }

    synchronized List<Entry> listActive() {
        pruneExpiredLocked(System.currentTimeMillis());
        return new ArrayList<>(entries.values());
    }

    synchronized void clear() {
        entries.clear();
    }

    private void pruneExpiredLocked(long nowMs) {
        Iterator<Map.Entry<String, Entry>> it = entries.entrySet().iterator();
        while (it.hasNext()) {
            Entry e = it.next().getValue();
            if (e == null || e.expiresAtMs <= nowMs || !e.file.exists()) {
                it.remove();
            }
        }
    }
}
