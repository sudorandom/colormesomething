package com.colormesomething.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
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
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.json.JSONObject;

@CapacitorPlugin(name = "ColorMeStorage")
public class ColorMeStoragePlugin extends Plugin {

    private static final String EMBEDDED_KEYWORD = "squirrel-coloring-v1";
    private static final byte[] PNG_SIGNATURE = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A
    };

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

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
    public void listPngs(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                File dir = getArtworksDir();
                File[] files = dir.listFiles();
                JSArray entries = new JSArray();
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
                File file = new File(getArtworksDir(), filename);
                if (!file.isFile()) {
                    call.reject("PNG file not found");
                    return;
                }
                byte[] data = readAllBytes(file);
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
                File file = new File(getArtworksDir(), filename);
                if (file.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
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
                File src = new File(getArtworksDir(), filename);
                if (!src.isFile()) {
                    call.reject("Stored PNG not found");
                    return;
                }
                File shareFile = new File(getShareCacheDir(), exportName);
                copyFile(src, shareFile);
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

                File zipFile = new File(getShareCacheDir(), zipFilename);
                int count = 0;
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
