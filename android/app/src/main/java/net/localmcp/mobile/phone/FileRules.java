package net.localmcp.mobile.phone;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Pure Java path jail and validation rules shared by phone_files and unit tests. */
final class FileRules {
    static final String LOC_INBOX = "inbox";
    static final String LOC_STORAGE = "storage";
    static final int MAX_READ_BYTES = 2 * 1024 * 1024;
    static final int MAX_WRITE_BYTES = 4 * 1024 * 1024;
    static final int DEFAULT_LIST_LIMIT = 200;
    static final int MAX_LIST_LIMIT = 1000;

    private FileRules() {}

    static String normalizeLocation(String raw) {
        if (raw == null) {
            return LOC_INBOX;
        }
        String clean = raw.trim().toLowerCase(Locale.ROOT);
        if (clean.isEmpty() || LOC_INBOX.equals(clean) || "transfer".equals(clean)) {
            return LOC_INBOX;
        }
        if (LOC_STORAGE.equals(clean) || "sdcard".equals(clean) || "external".equals(clean)) {
            return LOC_STORAGE;
        }
        throw new IllegalArgumentException("Unsupported location '" + raw + "'. Use 'storage' or 'inbox'.");
    }

    static String normalizeOp(String raw) {
        if (raw == null) {
            return "";
        }
        String clean = raw.trim().toLowerCase(Locale.ROOT);
        if ("put".equals(clean)) {
            return "write";
        }
        return clean;
    }

    static boolean isReadOnlyOp(String rawOp) {
        String op = normalizeOp(rawOp);
        return "list".equals(op) || "get".equals(op) || "read".equals(op) || "stat".equals(op);
    }

    static String validateRelativePath(String raw) {
        if (raw == null) {
            return "";
        }
        if (raw.indexOf('\0') >= 0) {
            throw new IllegalArgumentException("Path contains NUL byte.");
        }
        if (raw.indexOf('\\') >= 0) {
            throw new IllegalArgumentException("Path must use forward slashes.");
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || ".".equals(trimmed) || "/".equals(trimmed)) {
            return "";
        }
        if (trimmed.startsWith("/")) {
            throw new IllegalArgumentException("Path must be relative to the selected root.");
        }
        if (trimmed.length() >= 2 && Character.isLetter(trimmed.charAt(0)) && trimmed.charAt(1) == ':') {
            throw new IllegalArgumentException("Absolute drive paths are not allowed.");
        }
        String[] parts = trimmed.split("/");
        List<String> safe = new ArrayList<>(parts.length);
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part)) {
                continue;
            }
            if ("..".equals(part)) {
                throw new IllegalArgumentException("Parent directory traversal '..' is not allowed.");
            }
            safe.add(part);
        }
        return String.join("/", safe);
    }

    static boolean isWithinRoot(File canonicalRoot, File candidate) {
        if (canonicalRoot == null || candidate == null) {
            return false;
        }
        String rootPath = canonicalRoot.getPath();
        String targetPath = candidate.getPath();
        if (targetPath.equals(rootPath)) {
            return true;
        }
        String prefix = rootPath.endsWith(File.separator) ? rootPath : rootPath + File.separator;
        return targetPath.startsWith(prefix);
    }

    private static void verifySymlinkInRoot(File canonicalRoot, File entry) throws IOException {
        Path entryPath = entry.toPath();
        if (!Files.isSymbolicLink(entryPath)) {
            return;
        }
        Path linkTarget = Files.readSymbolicLink(entryPath);
        Path parent = entryPath.getParent();
        Path resolved = linkTarget.isAbsolute()
            ? linkTarget.normalize()
            : (parent == null ? linkTarget.normalize() : parent.resolve(linkTarget).normalize());
        File canonicalResolved = resolved.toFile().getCanonicalFile();
        if (!isWithinRoot(canonicalRoot, canonicalResolved)) {
            throw new SecurityException("Symlink escapes allowed storage root.");
        }
        File canonicalEntry = entry.getCanonicalFile();
        if (!isWithinRoot(canonicalRoot, canonicalEntry)) {
            throw new SecurityException("Symlink target escapes allowed storage root.");
        }
    }

    static File resolveJailedFile(File rootDir, String rawRelativePath) throws IOException {
        if (rootDir == null) {
            throw new IllegalArgumentException("Storage root is unavailable.");
        }
        File canonicalRoot = rootDir.getCanonicalFile();
        String rel = validateRelativePath(rawRelativePath);
        if (rel.isEmpty()) {
            return canonicalRoot;
        }
        File cur = canonicalRoot;
        for (String seg : rel.split("/")) {
            cur = new File(cur, seg);
            verifySymlinkInRoot(canonicalRoot, cur);
        }
        File canonicalTarget = cur.getCanonicalFile();
        if (!isWithinRoot(canonicalRoot, canonicalTarget)) {
            throw new SecurityException("Resolved path escapes allowed storage root.");
        }
        return canonicalTarget;
    }

    static File resolveJailedEntryForDelete(File rootDir, String rawRelativePath) throws IOException {
        if (rootDir == null) {
            throw new IllegalArgumentException("Storage root is unavailable.");
        }
        File canonicalRoot = rootDir.getCanonicalFile();
        String rel = validateRelativePath(rawRelativePath);
        if (rel.isEmpty()) {
            throw new IllegalArgumentException("Refusing to delete storage root.");
        }
        String[] parts = rel.split("/");
        File cur = canonicalRoot;
        for (int i = 0; i < parts.length - 1; i++) {
            cur = new File(cur, parts[i]);
            verifySymlinkInRoot(canonicalRoot, cur);
        }
        File canonicalParent = cur.getCanonicalFile();
        if (!isWithinRoot(canonicalRoot, canonicalParent)) {
            throw new SecurityException("Parent path escapes allowed storage root.");
        }
        File target = new File(canonicalParent, parts[parts.length - 1]);
        if (!Files.isSymbolicLink(target.toPath())) {
            File canonicalTarget = target.getCanonicalFile();
            if (!isWithinRoot(canonicalRoot, canonicalTarget) || canonicalTarget.equals(canonicalRoot)) {
                throw new SecurityException("Delete target escapes allowed storage root.");
            }
            return canonicalTarget;
        }
        // For symlinks, verify the link itself lives under canonicalRoot and remove the link entry.
        if (!isWithinRoot(canonicalRoot, target.getAbsoluteFile())) {
            throw new SecurityException("Symlink entry escapes allowed storage root.");
        }
        return target;
    }

    private static String canonicalPathOrRaw(File file) {
        try {
            return file.getCanonicalFile().getPath();
        } catch (IOException ignored) {
            return file.getAbsolutePath();
        }
    }

    static String relativize(File rootDir, File entry) {
        if (rootDir == null || entry == null) {
            return "";
        }
        String rootPath = canonicalPathOrRaw(rootDir);
        String entryPath;
        if (Files.isSymbolicLink(entry.toPath()) && entry.getParentFile() != null) {
            entryPath = new File(canonicalPathOrRaw(entry.getParentFile()), entry.getName()).getPath();
        } else {
            entryPath = canonicalPathOrRaw(entry);
        }
        if (entryPath.equals(rootPath)) {
            return "";
        }
        String prefix = rootPath.endsWith(File.separator) ? rootPath : rootPath + File.separator;
        String rel = entryPath.startsWith(prefix) ? entryPath.substring(prefix.length()) : entry.getName();
        return rel.replace(File.separatorChar, '/');
    }

    static int clampReadBytes(int requested) {
        if (requested <= 0) {
            return MAX_READ_BYTES;
        }
        return Math.min(requested, MAX_READ_BYTES);
    }

    static int clampListLimit(int requested) {
        if (requested <= 0) {
            return DEFAULT_LIST_LIMIT;
        }
        return Math.min(requested, MAX_LIST_LIMIT);
    }

    static boolean looksBinary(byte[] data, int len) {
        if (data == null || len <= 0) {
            return false;
        }
        int sniffLen = Math.min(len, 8192);
        for (int i = 0; i < sniffLen; i++) {
            if (data[i] == 0) {
                return true;
            }
        }
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            decoder.decode(ByteBuffer.wrap(data, 0, len));
            return false;
        } catch (CharacterCodingException e) {
            // Allow a trailing partial UTF-8 sequence when a read hit the byte cap.
            for (int trim = 1; trim <= 3 && trim < len; trim++) {
                try {
                    decoder.reset();
                    decoder.decode(ByteBuffer.wrap(data, 0, len - trim));
                    return false;
                } catch (CharacterCodingException ignored) {
                }
            }
            return true;
        }
    }
}
