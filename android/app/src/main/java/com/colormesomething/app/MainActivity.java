package com.colormesomething.app;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int MAX_SHARED_BYTES = 40 * 1024 * 1024;
    private final ExecutorService inboundExecutor = Executors.newSingleThreadExecutor();
    private final List<String> pendingPayloads = new ArrayList<>();
    private boolean webReady = false;
    private boolean enteredBackgroundSinceLastResume = false;

    private final class InboundBridge {
        @JavascriptInterface
        public void ready() {
            runOnUiThread(() -> {
                webReady = true;
                flushPendingPayloads();
            });
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(() -> finish());
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ColorMeStoragePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                dispatchHardwareBack();
            }
        });

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new InboundBridge(), "colorMeAndroidInbound");
        }
        handleIncomingIntent(getIntent());
    }

    private void dispatchHardwareBack() {
        if (getBridge() == null || getBridge().getWebView() == null) {
            finish();
            return;
        }
        String js = "(function(){"
            + "if(typeof window.__colorMeHandleNativeBack==='function'){window.__colorMeHandleNativeBack();return;}"
            + "if(window.colorMeAndroidInbound&&typeof window.colorMeAndroidInbound.exitApp==='function'){window.colorMeAndroidInbound.exitApp();}"
            + "})();";
        getBridge().getWebView().evaluateJavascript(js, null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    public void onStop() {
        enteredBackgroundSinceLastResume = true;
        dispatchAppLifecycle("background", false);
        super.onStop();
    }

    @Override
    public void onResume() {
        super.onResume();
        boolean afterBackground = enteredBackgroundSinceLastResume;
        enteredBackgroundSinceLastResume = false;
        dispatchAppLifecycle("active", afterBackground);
    }

    private void dispatchAppLifecycle(String state, boolean afterBackground) {
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        String js = "window.dispatchEvent(new CustomEvent('colormesomething:applifecycle',{detail:{state:'"
            + state
            + "',afterBackground:"
            + (afterBackground ? "true" : "false")
            + "}}));";
        webView.evaluateJavascript(js, null);
    }

    @Override
    public void onDestroy() {
        inboundExecutor.shutdownNow();
        super.onDestroy();
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_SEND.equals(action)) {
            uri = extractStreamUri(intent);
        } else if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        }
        if (uri == null) return;

        final Uri targetUri = uri;
        final String intentMime = intent.getType();
        inboundExecutor.execute(() -> {
            try (InputStream in = getContentResolver().openInputStream(targetUri)) {
                if (in == null) return;
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int read;
                int total = 0;
                while ((read = in.read(buf)) != -1) {
                    total += read;
                    if (total > MAX_SHARED_BYTES) return;
                    out.write(buf, 0, read);
                }
                byte[] bytes = out.toByteArray();
                if (bytes.length == 0) return;

                String mimeType = getContentResolver().getType(targetUri);
                if (mimeType == null || mimeType.isEmpty()) {
                    mimeType = (intentMime != null && !intentMime.isEmpty())
                        ? intentMime
                        : "image/png";
                }
                String filename = resolveFilename(targetUri, mimeType);
                JSONObject json = new JSONObject();
                json.put("filename", filename);
                json.put("mimeType", mimeType);
                json.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                String jsonString = json.toString();

                runOnUiThread(() -> {
                    if (webReady) {
                        evaluateDropJson(jsonString);
                    } else {
                        pendingPayloads.add(jsonString);
                    }
                });
            } catch (Exception ignored) {
                // Ignore unreadable URIs from external share intents
            }
        });
    }

    @SuppressWarnings("deprecation")
    private Uri extractStreamUri(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    private String resolveFilename(Uri uri, String mimeType) {
        String name = null;
        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    name = cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {
            // Fall back to URI last path segment
        }
        if (name == null || name.trim().isEmpty()) {
            name = uri.getLastPathSegment();
        }
        if (name == null || name.trim().isEmpty()) {
            String ext = "png";
            if ("image/jpeg".equalsIgnoreCase(mimeType)) ext = "jpg";
            else if ("image/webp".equalsIgnoreCase(mimeType)) ext = "webp";
            else if ("image/svg+xml".equalsIgnoreCase(mimeType)) ext = "svg";
            else if ("image/heic".equalsIgnoreCase(mimeType)) ext = "heic";
            else if ("image/heif".equalsIgnoreCase(mimeType)) ext = "heif";
            else if ("image/vnd.adobe.photoshop".equalsIgnoreCase(mimeType)) ext = "psd";
            else if ("application/pdf".equalsIgnoreCase(mimeType)) ext = "pdf";
            else if ("application/zip".equalsIgnoreCase(mimeType)) ext = "zip";
            return "shared-image." + ext;
        }
        return name.trim();
    }

    private void flushPendingPayloads() {
        if (!webReady || pendingPayloads.isEmpty()) return;
        List<String> items = new ArrayList<>(pendingPayloads);
        pendingPayloads.clear();
        for (String jsonString : items) {
            evaluateDropJson(jsonString);
        }
    }

    private void evaluateDropJson(String jsonString) {
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        String js = "(function(p){if(window.__colorMeNativeDropReady){window.dispatchEvent(new CustomEvent('colormesomething:nativedrop',{detail:p}));}else{(window.__colorMePendingNativeDrops=window.__colorMePendingNativeDrops||[]).push(p);}})(" + jsonString + ");";
        webView.evaluateJavascript(js, null);
    }
}
