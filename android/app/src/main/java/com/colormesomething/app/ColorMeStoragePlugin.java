package com.colormesomething.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.print.pdf.PrintedPdfDocument;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.json.JSONObject;

@CapacitorPlugin(name = "ColorMeStorage")
public class ColorMeStoragePlugin extends Plugin {

    private static final String EMBEDDED_KEYWORD = "squirrel-coloring-v1";
    private static final String PREFS_NAME = "color_me_storage_prefs";
    private static final String PREF_CUSTOM_TREE_URI = "custom_tree_uri";
    private static final String PREF_CUSTOM_TREE_LABEL = "custom_tree_label";
    private static final String DEFAULT_STORAGE_LABEL = "App Storage";
    private static final byte[] PNG_SIGNATURE = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A
    };

    private static final class MigrationSource {
        final boolean isCustom;
        final String label;
        final String treeUriString;

        MigrationSource(boolean isCustom, String label, String treeUriString) {
            this.isCustom = isCustom;
            this.label = label;
            this.treeUriString = treeUriString;
        }
    }

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private volatile MigrationSource pendingMigrationSource = null;

    private SharedPreferences getStoragePrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private String getSavedTreeUriString() {
        return getStoragePrefs().getString(PREF_CUSTOM_TREE_URI, null);
    }

    private String getSavedTreeLabel() {
        return getStoragePrefs().getString(PREF_CUSTOM_TREE_LABEL, null);
    }

    private void saveCustomTree(Uri uri, String label) {
        getStoragePrefs()
            .edit()
            .putString(PREF_CUSTOM_TREE_URI, uri.toString())
            .putString(PREF_CUSTOM_TREE_LABEL, label)
            .apply();
    }

    private void clearCustomTree() {
        getStoragePrefs()
            .edit()
            .remove(PREF_CUSTOM_TREE_URI)
            .remove(PREF_CUSTOM_TREE_LABEL)
            .apply();
    }

    private DocumentFile resolveTreeDocument(String uriString) {
        if (uriString == null || uriString.isEmpty()) return null;
        try {
            Uri uri = Uri.parse(uriString);
            DocumentFile doc = DocumentFile.fromTreeUri(getContext(), uri);
            if (doc != null && doc.exists() && doc.isDirectory() && doc.canRead() && doc.canWrite()) {
                return doc;
            }
        } catch (Exception ignored) {
            return null;
        }
        return null;
    }

    private DocumentFile requireCustomTreeOrNull() throws IOException {
        String uriStr = getSavedTreeUriString();
        if (uriStr == null || uriStr.isEmpty()) return null;
        DocumentFile doc = resolveTreeDocument(uriStr);
        if (doc == null) {
            throw new IOException("Selected storage folder is currently unavailable.");
        }
        return doc;
    }

    private String resolveDocumentLabel(DocumentFile doc, Uri uri) {
        String name = doc != null ? doc.getName() : null;
        if (name != null && !name.trim().isEmpty()) {
            return name.trim();
        }
        String seg = uri != null ? uri.getLastPathSegment() : null;
        if (seg != null && !seg.trim().isEmpty()) {
            int colon = seg.lastIndexOf(':');
            String tail = colon >= 0 ? seg.substring(colon + 1) : seg;
            int slash = tail.lastIndexOf('/');
            String last = slash >= 0 ? tail.substring(slash + 1) : tail;
            if (!last.trim().isEmpty()) {
                return last.trim();
            }
        }
        return "Selected Folder";
    }

    private JSObject buildLocationObject() {
        String uriStr = getSavedTreeUriString();
        JSObject loc = new JSObject();
        if (uriStr == null || uriStr.isEmpty()) {
            loc.put("isCustom", false);
            loc.put("label", DEFAULT_STORAGE_LABEL);
            loc.put("available", true);
            return loc;
        }
        DocumentFile doc = resolveTreeDocument(uriStr);
        String savedLabel = getSavedTreeLabel();
        if (doc != null) {
            String label = resolveDocumentLabel(doc, Uri.parse(uriStr));
            loc.put("isCustom", true);
            loc.put("label", label);
            loc.put("available", true);
            return loc;
        }
        loc.put("isCustom", true);
        loc.put("label", (savedLabel != null && !savedLabel.isEmpty()) ? savedLabel : "Selected Folder");
        loc.put("available", false);
        return loc;
    }

    private File getPreviewCacheDir() throws IOException {
        File dir = new File(getContext().getCacheDir(), "ColorMeSomethingPreviews");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create preview cache directory");
        }
        return dir;
    }

    private String buildPreviewCacheFilename(String filename, long modifiedAtMs) {
        CRC32 crc = new CRC32();
        crc.update(filename.getBytes(StandardCharsets.UTF_8));
        return String.format(Locale.US, "%08x-%d-v2.jpg", crc.getValue(), modifiedAtMs);
    }

    private String ensurePreviewThumbFromBytes(byte[] pngBytes, String filename, long modifiedAtMs) {
        try {
            File cacheFile = new File(getPreviewCacheDir(), buildPreviewCacheFilename(filename, modifiedAtMs));
            if (cacheFile.isFile() && cacheFile.length() > 0) {
                return cacheFile.getAbsolutePath();
            }
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.length, bounds);
            int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
            int sample = 1;
            while (maxDim / (sample * 2) >= 720) {
                sample *= 2;
            }
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.length, opts);
            if (bmp == null) return null;
            try (FileOutputStream out = new FileOutputStream(cacheFile)) {
                bmp.compress(Bitmap.CompressFormat.JPEG, 90, out);
                out.flush();
            } finally {
                bmp.recycle();
            }
            return cacheFile.getAbsolutePath();
        } catch (Exception ignored) {
            return null;
        }
    }

    private String ensurePreviewThumbForDocument(DocumentFile doc, String filename, long modifiedAtMs) {
        try {
            File cacheFile = new File(getPreviewCacheDir(), buildPreviewCacheFilename(filename, modifiedAtMs));
            if (cacheFile.isFile() && cacheFile.length() > 0) {
                return cacheFile.getAbsolutePath();
            }
            byte[] bytes = readAllBytes(doc.getUri());
            return ensurePreviewThumbFromBytes(bytes, filename, modifiedAtMs);
        } catch (Exception ignored) {
            return null;
        }
    }

    private void prunePreviewCache(Set<String> keepFilenames) {
        try {
            File[] files = getPreviewCacheDir().listFiles();
            if (files == null) return;
            for (File f : files) {
                if (!keepFilenames.contains(f.getName())) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Exception ignored) {
            // Best-effort cleanup
        }
    }

    private static void readFully(InputStream in, byte[] buf, int len) throws IOException {
        int off = 0;
        while (off < len) {
            int r = in.read(buf, off, len - off);
            if (r < 0) throw new EOFException();
            off += r;
        }
    }

    private static void skipFully(InputStream in, long count) throws IOException {
        long remaining = count;
        byte[] scratch = null;
        while (remaining > 0) {
            long skipped = in.skip(remaining);
            if (skipped > 0) {
                remaining -= skipped;
            } else {
                if (scratch == null) scratch = new byte[8192];
                int r = in.read(scratch, 0, (int) Math.min(scratch.length, remaining));
                if (r < 0) throw new EOFException();
                remaining -= r;
            }
        }
    }

    private static String extractEmbeddedTextFromStream(InputStream rawIn) {
        try (BufferedInputStream in = new BufferedInputStream(rawIn, 16384)) {
            byte[] sig = new byte[8];
            readFully(in, sig, 8);
            for (int i = 0; i < 8; i++) {
                if (sig[i] != PNG_SIGNATURE[i]) return null;
            }
            byte[] header = new byte[8];
            while (true) {
                try {
                    readFully(in, header, 8);
                } catch (EOFException eof) {
                    break;
                }
                long length =
                    ((long) (header[0] & 0xFF) << 24) |
                    ((long) (header[1] & 0xFF) << 16) |
                    ((long) (header[2] & 0xFF) << 8) |
                    ((long) (header[3] & 0xFF));
                String type = new String(header, 4, 4, StandardCharsets.US_ASCII);

                if (("zTXt".equals(type) || "tEXt".equals(type)) && length > 0 && length < 32L * 1024L * 1024L) {
                    byte[] payload = new byte[(int) length];
                    readFully(in, payload, (int) length);
                    skipFully(in, 4); // CRC
                    int nullIdx = -1;
                    for (int i = 0; i < payload.length; i++) {
                        if (payload[i] == 0) {
                            nullIdx = i;
                            break;
                        }
                    }
                    if (nullIdx > 0) {
                        String keyword = new String(payload, 0, nullIdx, StandardCharsets.US_ASCII);
                        if (EMBEDDED_KEYWORD.equals(keyword)) {
                            if ("zTXt".equals(type)) {
                                if (nullIdx + 1 < payload.length && payload[nullIdx + 1] == 0) {
                                    String b64 = Base64.encodeToString(
                                        payload,
                                        nullIdx + 2,
                                        payload.length - (nullIdx + 2),
                                        Base64.NO_WRAP
                                    );
                                    return "ztxtb64:" + b64;
                                }
                            } else {
                                return new String(
                                    payload,
                                    nullIdx + 1,
                                    payload.length - (nullIdx + 1),
                                    StandardCharsets.ISO_8859_1
                                );
                            }
                        }
                    }
                    continue;
                }

                if ("IEND".equals(type)) break;
                skipFully(in, length + 4L);
            }
        } catch (IOException ignored) {
            return null;
        }
        return null;
    }

    private String extractEmbeddedText(DocumentFile doc) {
        try (InputStream in = getContext().getContentResolver().openInputStream(doc.getUri())) {
            if (in == null) return null;
            return extractEmbeddedTextFromStream(in);
        } catch (Exception ignored) {
            return null;
        }
    }

    private byte[] readAllBytes(Uri uri) throws IOException {
        try (
            InputStream raw = getContext().getContentResolver().openInputStream(uri);
            ByteArrayOutputStream out = new ByteArrayOutputStream()
        ) {
            if (raw == null) throw new IOException("Could not open document stream");
            byte[] buf = new byte[65536];
            int read;
            while ((read = raw.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        }
    }

    private DocumentFile findDocumentByName(DocumentFile dir, String filename) {
        DocumentFile direct = dir.findFile(filename);
        if (direct != null && direct.isFile()) return direct;
        return null;
    }

    private int countArtworksInSource(MigrationSource source) {
        try {
            if (source.isCustom) {
                DocumentFile dir = resolveTreeDocument(source.treeUriString);
                if (dir == null) return 0;
                int count = 0;
                for (DocumentFile f : dir.listFiles()) {
                    if (!f.isFile()) continue;
                    String name = f.getName();
                    if (name == null || name.startsWith(".") || !name.toLowerCase(Locale.US).endsWith(".png")) continue;
                    if (extractEmbeddedText(f) != null) count++;
                }
                return count;
            }
            File dir = getArtworksDir();
            File[] files = dir.listFiles();
            if (files == null) return 0;
            int count = 0;
            for (File f : files) {
                if (!f.isFile()) continue;
                String name = f.getName();
                if (name.startsWith(".") || !name.toLowerCase(Locale.US).endsWith(".png")) continue;
                if (extractEmbeddedText(f) != null) count++;
            }
            return count;
        } catch (Exception ignored) {
            return 0;
        }
    }

    private static final class WrittenFileInfo {
        final String filename;
        final long modifiedAtMs;

        WrittenFileInfo(String filename, long modifiedAtMs) {
            this.filename = filename;
            this.modifiedAtMs = modifiedAtMs;
        }
    }

    private OutputStream openTruncatingOutputStream(Uri uri) throws IOException {
        try {
            OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt");
            if (out != null) return out;
        } catch (IllegalArgumentException | UnsupportedOperationException ignored) {
            // Some third-party SAF cloud providers only accept "w" mode
        }
        OutputStream fallback = getContext().getContentResolver().openOutputStream(uri, "w");
        if (fallback == null) {
            throw new IOException("Could not open output stream in selected folder");
        }
        return fallback;
    }

    private Set<String> listActiveFilenames() throws IOException {
        Set<String> names = new HashSet<>();
        DocumentFile customDir = requireCustomTreeOrNull();
        if (customDir != null) {
            for (DocumentFile f : customDir.listFiles()) {
                if (f.isFile() && f.getName() != null) {
                    names.add(f.getName());
                }
            }
            return names;
        }
        File[] files = getArtworksDir().listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.isFile()) {
                    names.add(f.getName());
                }
            }
        }
        return names;
    }

    private WrittenFileInfo writeBytesToActiveStorage(String filename, byte[] data) throws IOException {
        DocumentFile customDir = requireCustomTreeOrNull();
        if (customDir != null) {
            DocumentFile existing = findDocumentByName(customDir, filename);
            DocumentFile target = existing != null ? existing : customDir.createFile("image/png", filename);
            if (target == null) {
                throw new IOException("Could not create PNG in selected folder");
            }
            String actualName = target.getName();
            if (existing == null && actualName != null && actualName.toLowerCase(Locale.US).endsWith(".png.png")) {
                if (target.renameTo(filename)) {
                    actualName = target.getName();
                }
            }
            try (OutputStream out = openTruncatingOutputStream(target.getUri())) {
                out.write(data);
                out.flush();
            }
            long modMs = target.lastModified();
            if (modMs <= 0) {
                modMs = System.currentTimeMillis();
            }
            return new WrittenFileInfo(
                (actualName != null && !actualName.isEmpty()) ? actualName : filename,
                modMs
            );
        }
        File dir = getArtworksDir();
        File dest = new File(dir, filename);
        File temp = new File(dir, "." + filename + ".tmp");
        try (FileOutputStream out = new FileOutputStream(temp)) {
            out.write(data);
            out.getFD().sync();
        }
        if (!temp.renameTo(dest)) {
            copyFile(temp, dest);
            //noinspection ResultOfMethodCallIgnored
            temp.delete();
        }
        long modMs = dest.lastModified();
        return new WrittenFileInfo(filename, modMs > 0 ? modMs : System.currentTimeMillis());
    }

    private File getArtworksDir() throws IOException {
        Context ctx = getContext();
        File base = ctx.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        File dir = base != null
            ? new File(base, "ColorMeSomething")
            : new File(ctx.getFilesDir(), "artworks");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create artworks directory");
        }
        return dir;
    }

    private File getShareCacheDir() throws IOException {
        File dir = new File(getContext().getCacheDir(), "ColorMeSomethingShare");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create share cache directory");
        }
        return dir;
    }

    private static String sanitizePngFilename(String raw) {
        if (raw == null) return null;
        String base = new File(raw).getName().trim();
        if (base.isEmpty() || base.startsWith(".") || !base.toLowerCase(Locale.US).endsWith(".png")) {
            return null;
        }
        return base;
    }

    private static String sanitizeExportFilename(String raw, String fallback) {
        if (raw == null) return fallback;
        String base = new File(raw).getName().trim();
        if (base.isEmpty() || base.startsWith(".")) return fallback;
        return base;
    }

    private static byte[] decodeDataUrlOrBase64(String input) {
        if (input == null || input.isEmpty()) return null;
        String b64 = input;
        int commaIdx = input.indexOf(',');
        if (commaIdx >= 0) {
            b64 = input.substring(commaIdx + 1);
        }
        return Base64.decode(b64, Base64.DEFAULT);
    }

    /**
     * Reads only the `squirrel-coloring-v1` `zTXt` or legacy `tEXt` chunk from a PNG file by seeking past `IDAT`
     * pixel chunks so listing dozens of drawings stays fast and low-memory.
     */
    private static String extractEmbeddedText(File file) {
        try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
            long fileLength = raf.length();
            if (fileLength < 20) return null;

            byte[] sig = new byte[8];
            raf.readFully(sig);
            for (int i = 0; i < 8; i++) {
                if (sig[i] != PNG_SIGNATURE[i]) return null;
            }

            long offset = 8;
            byte[] header = new byte[8];
            while (offset + 12 <= fileLength) {
                raf.seek(offset);
                raf.readFully(header);
                long length =
                    ((long) (header[0] & 0xFF) << 24) |
                    ((long) (header[1] & 0xFF) << 16) |
                    ((long) (header[2] & 0xFF) << 8) |
                    ((long) (header[3] & 0xFF));
                String type = new String(header, 4, 4, StandardCharsets.US_ASCII);

                if (("zTXt".equals(type) || "tEXt".equals(type)) && length > 0 && length < 32L * 1024L * 1024L && offset + 12 + length <= fileLength) {
                    byte[] payload = new byte[(int) length];
                    raf.readFully(payload);
                    int nullIdx = -1;
                    for (int i = 0; i < payload.length; i++) {
                        if (payload[i] == 0) {
                            nullIdx = i;
                            break;
                        }
                    }
                    if (nullIdx > 0) {
                        String keyword = new String(payload, 0, nullIdx, StandardCharsets.US_ASCII);
                        if (EMBEDDED_KEYWORD.equals(keyword)) {
                            if ("zTXt".equals(type)) {
                                if (nullIdx + 1 < payload.length && payload[nullIdx + 1] == 0) {
                                    String b64 = Base64.encodeToString(
                                        payload,
                                        nullIdx + 2,
                                        payload.length - (nullIdx + 2),
                                        Base64.NO_WRAP
                                    );
                                    return "ztxtb64:" + b64;
                                }
                            } else {
                                return new String(
                                    payload,
                                    nullIdx + 1,
                                    payload.length - (nullIdx + 1),
                                    StandardCharsets.ISO_8859_1
                                );
                            }
                        }
                    }
                }

                if ("IEND".equals(type)) break;
                offset += 12L + length;
            }
        } catch (IOException ignored) {
            return null;
        }
        return null;
    }

    private static void copyFile(File src, File dst) throws IOException {
        try (
            BufferedInputStream in = new BufferedInputStream(new FileInputStream(src));
            BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(dst))
        ) {
            byte[] buf = new byte[65536];
            int read;
            while ((read = in.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            out.flush();
        }
    }

    private static byte[] readAllBytes(File file) throws IOException {
        try (
            BufferedInputStream in = new BufferedInputStream(new FileInputStream(file));
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.min(file.length(), 1024 * 1024))
        ) {
            byte[] buf = new byte[65536];
            int read;
            while ((read = in.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        }
    }

    private static long computeCrc32(File file) throws IOException {
        CRC32 crc = new CRC32();
        try (BufferedInputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[65536];
            int read;
            while ((read = in.read(buf)) != -1) {
                crc.update(buf, 0, read);
            }
        }
        return crc.getValue();
    }

    private void presentShareIntent(File file, String mimeType, String title) {
        Context ctx = getContext();
        String authority = ctx.getPackageName() + ".fileprovider";
        Uri contentUri = FileProvider.getUriForFile(ctx, authority, file);

        Intent sendIntent = new Intent(Intent.ACTION_SEND);
        sendIntent.setType(mimeType);
        sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
        if (title != null && !title.isEmpty()) {
            sendIntent.putExtra(Intent.EXTRA_TITLE, title);
            sendIntent.putExtra(Intent.EXTRA_SUBJECT, title);
        }
        sendIntent.setClipData(ClipData.newUri(ctx.getContentResolver(), title != null ? title : file.getName(), contentUri));
        sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

        Intent chooser = Intent.createChooser(sendIntent, title != null && !title.isEmpty() ? title : file.getName());
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (getActivity() != null) {
            getActivity().startActivity(chooser);
        } else {
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
        }
    }

    @PluginMethod
    public void getStorageLocation(PluginCall call) {
        ioExecutor.execute(() -> {
            JSObject result = new JSObject();
            result.put("location", buildLocationObject());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void pickStorageFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onStorageFolderPicked");
    }

    @ActivityCallback
    private void onStorageFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        Uri treeUri = result.getData().getData();
        int takeFlags = result.getData().getFlags() &
            (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        if (takeFlags == 0) {
            takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        }
        try {
            getContext().getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
        } catch (Exception e) {
            call.reject("Could not persist permission for the selected folder: " + e.getMessage(), e);
            return;
        }

        ioExecutor.execute(() -> {
            try {
                DocumentFile pickedDoc = DocumentFile.fromTreeUri(getContext(), treeUri);
                if (pickedDoc == null || !pickedDoc.exists() || !pickedDoc.isDirectory() || !pickedDoc.canWrite()) {
                    call.reject("Selected folder is not writable");
                    return;
                }
                String prevUri = getSavedTreeUriString();
                boolean prevIsCustom = prevUri != null && !prevUri.isEmpty();
                String prevLabel = prevIsCustom
                    ? (getSavedTreeLabel() != null ? getSavedTreeLabel() : "Selected Folder")
                    : DEFAULT_STORAGE_LABEL;
                MigrationSource prevSource = new MigrationSource(prevIsCustom, prevLabel, prevUri);
                boolean isSameFolder = prevIsCustom && treeUri.toString().equals(prevUri);
                int prevCount = isSameFolder ? 0 : countArtworksInSource(prevSource);

                String nextLabel = resolveDocumentLabel(pickedDoc, treeUri);
                saveCustomTree(treeUri, nextLabel);
                pendingMigrationSource = prevCount > 0 ? prevSource : null;

                JSObject loc = new JSObject();
                loc.put("isCustom", true);
                loc.put("label", nextLabel);
                loc.put("available", true);

                JSObject res = new JSObject();
                res.put("cancelled", false);
                res.put("location", loc);
                if (prevCount > 0) {
                    res.put("previousLabel", prevLabel);
                    res.put("previousCount", prevCount);
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Failed to configure selected folder: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void resetStorageFolder(PluginCall call) {
        ioExecutor.execute(() -> {
            String prevUri = getSavedTreeUriString();
            boolean prevIsCustom = prevUri != null && !prevUri.isEmpty();
            String prevLabel = prevIsCustom
                ? (getSavedTreeLabel() != null ? getSavedTreeLabel() : "Selected Folder")
                : DEFAULT_STORAGE_LABEL;
            MigrationSource prevSource = new MigrationSource(prevIsCustom, prevLabel, prevUri);
            int prevCount = prevIsCustom ? countArtworksInSource(prevSource) : 0;

            clearCustomTree();
            pendingMigrationSource = prevCount > 0 ? prevSource : null;

            JSObject res = new JSObject();
            res.put("location", buildLocationObject());
            if (prevCount > 0) {
                res.put("previousLabel", prevLabel);
                res.put("previousCount", prevCount);
            }
            call.resolve(res);
        });
    }

    @PluginMethod
    public void copyPreviousFolderPngs(PluginCall call) {
        ioExecutor.execute(() -> {
            MigrationSource source = pendingMigrationSource;
            if (source == null) {
                JSObject res = new JSObject();
                res.put("copied", 0);
                call.resolve(res);
                return;
            }
            try {
                Set<String> existingDestNames = listActiveFilenames();
                int copied = 0;
                if (source.isCustom) {
                    DocumentFile srcDir = resolveTreeDocument(source.treeUriString);
                    if (srcDir != null) {
                        for (DocumentFile f : srcDir.listFiles()) {
                            if (!f.isFile()) continue;
                            String name = sanitizePngFilename(f.getName());
                            if (name == null) continue;
                            if (existingDestNames.contains(name)) continue;
                            if (extractEmbeddedText(f) == null) continue;
                            byte[] data = readAllBytes(f.getUri());
                            writeBytesToActiveStorage(name, data);
                            existingDestNames.add(name);
                            copied++;
                        }
                    }
                } else {
                    File srcDir = getArtworksDir();
                    File[] files = srcDir.listFiles();
                    if (files != null) {
                        for (File f : files) {
                            if (!f.isFile()) continue;
                            String name = sanitizePngFilename(f.getName());
                            if (name == null) continue;
                            if (existingDestNames.contains(name)) continue;
                            if (extractEmbeddedText(f) == null) continue;
                            byte[] data = readAllBytes(f);
                            writeBytesToActiveStorage(name, data);
                            existingDestNames.add(name);
                            copied++;
                        }
                    }
                }
                pendingMigrationSource = null;
                JSObject res = new JSObject();
                res.put("copied", copied);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Failed to copy drawings: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listPngs(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                JSArray entries = new JSArray();
                DocumentFile customDir = requireCustomTreeOrNull();
                if (customDir != null) {
                    Set<String> keepFilenames = new HashSet<>();
                    for (DocumentFile doc : customDir.listFiles()) {
                        if (!doc.isFile()) continue;
                        String name = doc.getName();
                        if (name == null || name.startsWith(".") || !name.toLowerCase(Locale.US).endsWith(".png")) continue;
                        String embeddedText = extractEmbeddedText(doc);
                        if (embeddedText == null) continue;

                        long modifiedAtMs = doc.lastModified();
                        String thumbPath = ensurePreviewThumbForDocument(doc, name, modifiedAtMs);
                        if (thumbPath != null) {
                            keepFilenames.add(new File(thumbPath).getName());
                        }

                        JSObject obj = new JSObject();
                        obj.put("filename", name);
                        obj.put("byteSize", doc.length());
                        obj.put("modifiedAtMs", modifiedAtMs);
                        obj.put("embeddedText", embeddedText);
                        if (thumbPath != null) {
                            obj.put("filePath", thumbPath);
                        }
                        entries.put(obj);
                    }
                    prunePreviewCache(keepFilenames);
                } else {
                    File dir = getArtworksDir();
                    File[] files = dir.listFiles();
                    if (files != null) {
                        for (File file : files) {
                            if (!file.isFile()) continue;
                            String name = file.getName();
                            if (name.startsWith(".") || !name.toLowerCase(Locale.US).endsWith(".png")) continue;
                            String embeddedText = extractEmbeddedText(file);
                            if (embeddedText == null) continue;

                            JSObject obj = new JSObject();
                            obj.put("filename", name);
                            obj.put("byteSize", file.length());
                            obj.put("modifiedAtMs", file.lastModified());
                            obj.put("embeddedText", embeddedText);
                            obj.put("filePath", file.getAbsolutePath());
                            entries.put(obj);
                        }
                    }
                }
                JSObject result = new JSObject();
                result.put("entries", entries);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Failed to list PNGs: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void writePng(PluginCall call) {
        String filename = sanitizePngFilename(call.getString("filename"));
        String base64 = call.getString("base64");
        String replaceFilename = sanitizePngFilename(call.getString("replaceFilename"));
        if (filename == null || base64 == null) {
            call.reject("Invalid writePng arguments");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                DocumentFile customDir = requireCustomTreeOrNull();
                if (customDir != null) {
                    WrittenFileInfo written = writeBytesToActiveStorage(filename, data);
                    if (replaceFilename != null && !replaceFilename.equals(written.filename)) {
                        DocumentFile oldDoc = findDocumentByName(customDir, replaceFilename);
                        if (oldDoc != null) {
                            oldDoc.delete();
                        }
                    }
                    String thumbPath = ensurePreviewThumbFromBytes(data, written.filename, written.modifiedAtMs);
                    JSObject result = new JSObject();
                    result.put("filename", written.filename);
                    result.put("byteSize", data.length);
                    result.put("modifiedAtMs", written.modifiedAtMs);
                    if (thumbPath != null) {
                        result.put("filePath", thumbPath);
                    }
                    call.resolve(result);
                    return;
                }

                File dir = getArtworksDir();
                File dest = new File(dir, filename);
                File temp = new File(dir, "." + filename + ".tmp");
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    out.write(data);
                    out.getFD().sync();
                }
                if (!temp.renameTo(dest)) {
                    copyFile(temp, dest);
                    //noinspection ResultOfMethodCallIgnored
                    temp.delete();
                }
                if (replaceFilename != null && !replaceFilename.equals(filename)) {
                    File oldFile = new File(dir, replaceFilename);
                    if (oldFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        oldFile.delete();
                    }
                }
                JSObject result = new JSObject();
                result.put("filename", filename);
                result.put("byteSize", data.length);
                result.put("modifiedAtMs", dest.lastModified());
                result.put("filePath", dest.getAbsolutePath());
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Failed to write PNG: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readPng(PluginCall call) {
        String filename = sanitizePngFilename(call.getString("filename"));
        if (filename == null) {
            call.reject("Invalid readPng filename");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                byte[] data;
                DocumentFile customDir = requireCustomTreeOrNull();
                if (customDir != null) {
                    DocumentFile doc = findDocumentByName(customDir, filename);
                    if (doc == null) {
                        call.reject("PNG file not found");
                        return;
                    }
                    data = readAllBytes(doc.getUri());
                } else {
                    File file = new File(getArtworksDir(), filename);
                    if (!file.isFile()) {
                        call.reject("PNG file not found");
                        return;
                    }
                    data = readAllBytes(file);
                }
                JSObject result = new JSObject();
                result.put("filename", filename);
                result.put("byteSize", data.length);
                result.put("base64", Base64.encodeToString(data, Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Failed to read PNG: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deletePng(PluginCall call) {
        String filename = sanitizePngFilename(call.getString("filename"));
        if (filename == null) {
            call.reject("Invalid deletePng filename");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                DocumentFile customDir = requireCustomTreeOrNull();
                if (customDir != null) {
                    DocumentFile doc = findDocumentByName(customDir, filename);
                    if (doc != null) {
                        doc.delete();
                    }
                } else {
                    File file = new File(getArtworksDir(), filename);
                    if (file.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        file.delete();
                    }
                }
                JSObject result = new JSObject();
                result.put("ok", true);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Failed to delete PNG: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void shareStoredPng(PluginCall call) {
        String filename = sanitizePngFilename(call.getString("filename"));
        if (filename == null) {
            call.reject("Invalid shareStoredPng filename");
            return;
        }
        String exportName = sanitizeExportFilename(call.getString("exportName"), filename);
        String title = call.getString("title", exportName);
        ioExecutor.execute(() -> {
            try {
                File shareFile = new File(getShareCacheDir(), exportName);
                DocumentFile customDir = requireCustomTreeOrNull();
                if (customDir != null) {
                    DocumentFile doc = findDocumentByName(customDir, filename);
                    if (doc == null) {
                        call.reject("Stored PNG not found");
                        return;
                    }
                    byte[] data = readAllBytes(doc.getUri());
                    try (FileOutputStream out = new FileOutputStream(shareFile)) {
                        out.write(data);
                        out.flush();
                    }
                } else {
                    File src = new File(getArtworksDir(), filename);
                    if (!src.isFile()) {
                        call.reject("Stored PNG not found");
                        return;
                    }
                    copyFile(src, shareFile);
                }
                getBridge().executeOnMainThread(() -> {
                    try {
                        presentShareIntent(shareFile, "image/png", title);
                        JSObject result = new JSObject();
                        result.put("status", "shared");
                        call.resolve(result);
                    } catch (Exception e) {
                        call.reject("Failed to launch share sheet: " + e.getMessage(), e);
                    }
                });
            } catch (Exception e) {
                call.reject("Failed to prepare shared PNG: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String dataUrl = call.getString("dataUrl");
        String filename = sanitizeExportFilename(call.getString("filename"), "coloring-page.png");
        String mimeType = call.getString("mimeType", filename.endsWith(".zip") ? "application/zip" : "image/png");
        String title = call.getString("title", filename);
        if (dataUrl == null || dataUrl.isEmpty()) {
            call.reject("Missing dataUrl");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                byte[] data = decodeDataUrlOrBase64(dataUrl);
                if (data == null || data.length == 0) {
                    call.reject("Invalid file data");
                    return;
                }
                File shareFile = new File(getShareCacheDir(), filename);
                try (FileOutputStream out = new FileOutputStream(shareFile)) {
                    out.write(data);
                    out.flush();
                }
                getBridge().executeOnMainThread(() -> {
                    try {
                        presentShareIntent(shareFile, mimeType, title);
                        JSObject result = new JSObject();
                        result.put("status", "shared");
                        call.resolve(result);
                    } catch (Exception e) {
                        call.reject("Failed to launch share sheet: " + e.getMessage(), e);
                    }
                });
            } catch (Exception e) {
                call.reject("Failed to prepare shared file: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void exportZip(PluginCall call) {
        String zipFilename = sanitizeExportFilename(call.getString("zipFilename"), "coloring-book.zip");
        JSArray rawEntries = call.getArray("entries");
        if (rawEntries == null || rawEntries.length() == 0) {
            call.reject("No PNG entries provided");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                DocumentFile customDir = requireCustomTreeOrNull();
                File zipFile = new File(getShareCacheDir(), zipFilename);
                int count = 0;

                if (customDir != null) {
                    Map<String, DocumentFile> docsByName = new HashMap<>();
                    for (DocumentFile doc : customDir.listFiles()) {
                        if (doc.isFile() && doc.getName() != null) {
                            docsByName.put(doc.getName(), doc);
                        }
                    }
                    List<DocumentFile> sourceDocs = new ArrayList<>();
                    List<String> archiveNames = new ArrayList<>();
                    for (int i = 0; i < rawEntries.length(); i++) {
                        JSONObject item = rawEntries.optJSONObject(i);
                        if (item == null) continue;
                        String safeName = sanitizePngFilename(item.optString("filename", null));
                        if (safeName == null) continue;
                        String archiveName = sanitizeExportFilename(item.optString("archiveName", null), safeName);
                        DocumentFile doc = docsByName.get(safeName);
                        if (doc != null && doc.isFile() && doc.length() > 0) {
                            sourceDocs.add(doc);
                            archiveNames.add(archiveName);
                        }
                    }
                    if (sourceDocs.isEmpty()) {
                        call.reject("No PNG files found to archive");
                        return;
                    }
                    try (ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(zipFile)))) {
                        for (int i = 0; i < sourceDocs.size(); i++) {
                            DocumentFile doc = sourceDocs.get(i);
                            String archiveName = archiveNames.get(i);
                            byte[] data = readAllBytes(doc.getUri());
                            CRC32 crc = new CRC32();
                            crc.update(data);

                            ZipEntry entry = new ZipEntry(archiveName);
                            entry.setMethod(ZipEntry.STORED);
                            entry.setSize(data.length);
                            entry.setCompressedSize(data.length);
                            entry.setCrc(crc.getValue());
                            entry.setTime(doc.lastModified());
                            zos.putNextEntry(entry);
                            zos.write(data);
                            zos.closeEntry();
                            count++;
                        }
                        zos.finish();
                    }
                } else {
                    File dir = getArtworksDir();
                    List<File> sourceFiles = new ArrayList<>();
                    List<String> archiveNames = new ArrayList<>();
                    for (int i = 0; i < rawEntries.length(); i++) {
                        JSONObject item = rawEntries.optJSONObject(i);
                        if (item == null) continue;
                        String safeName = sanitizePngFilename(item.optString("filename", null));
                        if (safeName == null) continue;
                        String archiveName = sanitizeExportFilename(item.optString("archiveName", null), safeName);
                        File src = new File(dir, safeName);
                        if (src.isFile() && src.length() > 0) {
                            sourceFiles.add(src);
                            archiveNames.add(archiveName);
                        }
                    }
                    if (sourceFiles.isEmpty()) {
                        call.reject("No PNG files found to archive");
                        return;
                    }

                    try (ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(zipFile)))) {
                        byte[] buf = new byte[65536];
                        for (int i = 0; i < sourceFiles.size(); i++) {
                            File src = sourceFiles.get(i);
                            String archiveName = archiveNames.get(i);
                            long size = src.length();
                            long crc = computeCrc32(src);

                            ZipEntry entry = new ZipEntry(archiveName);
                            entry.setMethod(ZipEntry.STORED);
                            entry.setSize(size);
                            entry.setCompressedSize(size);
                            entry.setCrc(crc);
                            entry.setTime(src.lastModified());
                            zos.putNextEntry(entry);

                            try (BufferedInputStream in = new BufferedInputStream(new FileInputStream(src))) {
                                int read;
                                while ((read = in.read(buf)) != -1) {
                                    zos.write(buf, 0, read);
                                }
                            }
                            zos.closeEntry();
                            count++;
                        }
                        zos.finish();
                    }
                }

                final int writtenCount = count;
                getBridge().executeOnMainThread(() -> {
                    try {
                        presentShareIntent(zipFile, "application/zip", "Color Me Something Book");
                        JSObject result = new JSObject();
                        result.put("status", "shared");
                        result.put("count", writtenCount);
                        call.resolve(result);
                    } catch (Exception e) {
                        call.reject("Failed to share ZIP: " + e.getMessage(), e);
                    }
                });
            } catch (Exception e) {
                call.reject("Failed to create ZIP archive: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void printImage(PluginCall call) {
        String dataUrl = call.getString("dataUrl");
        String title = call.getString("title", "Color Me Something");
        if (dataUrl == null || dataUrl.isEmpty()) {
            call.reject("Missing image dataUrl");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                byte[] data = decodeDataUrlOrBase64(dataUrl);
                if (data == null || data.length == 0) {
                    call.reject("Invalid image data");
                    return;
                }
                Bitmap bitmap = BitmapFactory.decodeByteArray(data, 0, data.length);
                if (bitmap == null) {
                    call.reject("Could not decode image for printing");
                    return;
                }
                getBridge().executeOnMainThread(() -> {
                    try {
                        if (getActivity() == null) {
                            bitmap.recycle();
                            call.reject("Activity unavailable");
                            return;
                        }
                        PrintManager printManager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                        if (printManager == null) {
                            bitmap.recycle();
                            call.reject("Print service unavailable");
                            return;
                        }
                        String jobName = (title != null && !title.isEmpty()) ? title : "Color Me Something";
                        PrintAttributes.Builder attrBuilder = new PrintAttributes.Builder()
                            .setColorMode(PrintAttributes.COLOR_MODE_COLOR);
                        if (bitmap.getWidth() > bitmap.getHeight()) {
                            attrBuilder.setMediaSize(PrintAttributes.MediaSize.UNKNOWN_LANDSCAPE);
                        } else {
                            attrBuilder.setMediaSize(PrintAttributes.MediaSize.UNKNOWN_PORTRAIT);
                        }
                        printManager.print(
                            jobName,
                            new BitmapPrintDocumentAdapter(getActivity(), jobName, bitmap),
                            attrBuilder.build()
                        );
                        JSObject result = new JSObject();
                        result.put("ok", true);
                        call.resolve(result);
                    } catch (Exception e) {
                        bitmap.recycle();
                        call.reject("Failed to start print job: " + e.getMessage(), e);
                    }
                });
            } catch (Exception e) {
                call.reject("Failed to prepare print image: " + e.getMessage(), e);
            }
        });
    }

    private static final class BitmapPrintDocumentAdapter extends PrintDocumentAdapter {
        private final Context context;
        private final String jobName;
        private final Bitmap bitmap;
        private PrintAttributes attributes;

        BitmapPrintDocumentAdapter(Context context, String jobName, Bitmap bitmap) {
            this.context = context;
            this.jobName = jobName;
            this.bitmap = bitmap;
        }

        @Override
        public void onLayout(
            PrintAttributes oldAttributes,
            PrintAttributes newAttributes,
            CancellationSignal cancellationSignal,
            LayoutResultCallback callback,
            Bundle extras
        ) {
            this.attributes = newAttributes;
            if (cancellationSignal.isCanceled()) {
                callback.onLayoutCancelled();
                return;
            }
            PrintDocumentInfo info = new PrintDocumentInfo.Builder(jobName + ".pdf")
                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(1)
                .build();
            callback.onLayoutFinished(info, !newAttributes.equals(oldAttributes));
        }

        @Override
        public void onWrite(
            PageRange[] pages,
            ParcelFileDescriptor destination,
            CancellationSignal cancellationSignal,
            WriteResultCallback callback
        ) {
            PrintedPdfDocument pdf = new PrintedPdfDocument(context, attributes);
            try {
                PdfDocument.Page page = pdf.startPage(0);
                if (cancellationSignal.isCanceled()) {
                    callback.onWriteCancelled();
                    return;
                }
                Canvas canvas = page.getCanvas();
                canvas.drawColor(Color.WHITE);

                int pageW = canvas.getWidth();
                int pageH = canvas.getHeight();
                float margin = Math.min(pageW, pageH) * 0.04f;
                float availW = Math.max(1f, pageW - margin * 2f);
                float availH = Math.max(1f, pageH - margin * 2f);
                float scale = Math.min(availW / bitmap.getWidth(), availH / bitmap.getHeight());
                float drawW = bitmap.getWidth() * scale;
                float drawH = bitmap.getHeight() * scale;
                float left = (pageW - drawW) * 0.5f;
                float top = (pageH - drawH) * 0.5f;
                Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                canvas.drawBitmap(bitmap, null, new RectF(left, top, left + drawW, top + drawH), paint);

                pdf.finishPage(page);
                try (FileOutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
                    pdf.writeTo(out);
                }
                callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
            } catch (Exception e) {
                callback.onWriteFailed(e.getMessage());
            } finally {
                pdf.close();
            }
        }

        @Override
        public void onFinish() {
            if (!bitmap.isRecycled()) {
                bitmap.recycle();
            }
        }
    }
}
