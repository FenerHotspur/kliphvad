package dk.sefblood.kliphvad;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    static final String TAG = "KlipHvad";
    static final String HOST = "klip.local";
    static final int REQ_FOLDER = 41;
    static final int REQ_MUSIC = 42;
    static final int REQ_FILE = 43;
    static final String KAYNAK = "Movies/KlipHvad Kaynak/";

    WebView web;
    SharedPreferences prefs;
    final HashMap<Integer, Out> outs = new HashMap<>();
    int nextOut = 1;

    static class Out {
        Uri uri;
        ParcelFileDescriptor pfd;
        FileChannel ch;
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("kh", MODE_PRIVATE);
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        w.setStatusBarColor(0xFF0B0B0F);
        w.setNavigationBarColor(0xFF0B0B0F);

        final Thread.UncaughtExceptionHandler def = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            public void uncaughtException(Thread t, Throwable e) {
                try { prefs.edit().putString("crash", "java: " + Log.getStackTraceString(e).substring(0, Math.min(1500, Log.getStackTraceString(e).length()))).commit(); } catch (Throwable ignored) {}
                if (def != null) def.uncaughtException(t, e);
            }
        });
        setupWeb("");
        createChannel();
        handleShare(getIntent());
    }

    void setupWeb(String q) {
        web = new WebView(this);
        web.setBackgroundColor(0xFF0B0B0F);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.i(TAG, m.message() + " @" + m.lineNumber());
                return true;
            }
        });
        setContentView(web);
        web.loadUrl("https://" + HOST + "/index.html" + q);
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        handleShare(i);
    }

    // "Paylaş → KlipHvad": copy shared videos into Movies/KlipHvad Kaynak
    void handleShare(final Intent i) {
        if (i == null) return;
        final java.util.ArrayList<Uri> uris = new java.util.ArrayList<>();
        try {
            if (Intent.ACTION_SEND.equals(i.getAction())) {
                Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null) uris.add(u);
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) {
                java.util.ArrayList<Uri> l = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (l != null) uris.addAll(l);
            }
        } catch (Exception e) { Log.w(TAG, e); }
        if (uris.isEmpty()) return;
        setIntent(new Intent());
        new Thread(new Runnable() {
            public void run() {
                int ok = 0;
                for (Uri u : uris) {
                    try {
                        String name = "paylasim_" + System.currentTimeMillis() + "_" + ok + ".mp4";
                        Cursor c = getContentResolver().query(u, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null);
                        if (c != null) { if (c.moveToFirst() && c.getString(0) != null) name = c.getString(0); c.close(); }
                        ContentValues v = new ContentValues();
                        v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
                        v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                        v.put(MediaStore.Video.Media.RELATIVE_PATH, KAYNAK);
                        Uri dst = getContentResolver().insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
                        InputStream in = getContentResolver().openInputStream(u);
                        java.io.OutputStream out = getContentResolver().openOutputStream(dst);
                        byte[] buf = new byte[1 << 16]; int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                        in.close(); out.close();
                        ok++;
                    } catch (Throwable e) { Log.w(TAG, "share copy", e); }
                }
                js("window.KH&&KH.onShared(" + ok + ")");
            }
        }).start();
    }

    void listKaynak(StringBuilder out) {
        Cursor c = null;
        try {
            c = getContentResolver().query(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                    new String[]{MediaStore.Video.Media._ID, MediaStore.Video.Media.DISPLAY_NAME, MediaStore.Video.Media.SIZE, MediaStore.Video.Media.DATE_MODIFIED},
                    MediaStore.Video.Media.RELATIVE_PATH + "=?", new String[]{KAYNAK}, null);
            while (c != null && c.moveToNext()) {
                Uri u = android.content.ContentUris.withAppendedId(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, c.getLong(0));
                if (out.length() > 1) out.append(',');
                out.append("{\"uri\":").append(q(u.toString()))
                   .append(",\"name\":").append(q("Kaynak/" + c.getString(1)))
                   .append(",\"mime\":\"video/mp4\",\"size\":").append(c.getLong(2))
                   .append(",\"mtime\":").append(c.getLong(3) * 1000).append('}');
            }
        } catch (Exception e) { Log.w(TAG, e); } finally { if (c != null) c.close(); }
    }

    void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel("kh", "KlipHvad", NotificationManager.IMPORTANCE_DEFAULT);
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(c);
        }
    }

    void js(final String code) {
        runOnUiThread(new Runnable() {
            public void run() {
                if (web != null) web.evaluateJavascript(code, null);
            }
        });
    }

    static String q(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 32) b.append(String.format("\\u%04x", (int) c));
            else b.append(c);
        }
        return b.append('"').toString();
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE) {
            String u = (res == RESULT_OK && data != null && data.getData() != null) ? data.getData().toString() : null;
            js("window.KH&&KH.onPicked('file'," + q(u) + ")");
            return;
        }
        if ((req == REQ_FOLDER || req == REQ_MUSIC) && res == RESULT_OK && data != null && data.getData() != null) {
            Uri u = data.getData();
            try {
                getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception e) { Log.w(TAG, e); }
            String key = req == REQ_FOLDER ? "folder" : "music";
            prefs.edit().putString(key, u.toString()).apply();
            js("window.KH&&KH.onPicked(" + q(key) + "," + q(u.toString()) + ")");
        } else if (req == REQ_FOLDER || req == REQ_MUSIC) {
            js("window.KH&&KH.onPicked(null,null)");
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        if (e.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (e.getAction() == KeyEvent.ACTION_UP && web != null) {
                web.evaluateJavascript("(window.KH&&KH.back)?KH.back():'exit'", new ValueCallback<String>() {
                    public void onReceiveValue(String v) {
                        if (v == null || v.contains("exit")) finish();
                    }
                });
            }
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    // ---------- list videos in a SAF tree ----------
    void listTree(Uri tree, String docId, String prefix, String mimePrefix, StringBuilder out, int depth) {
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId);
        Cursor c = null;
        try {
            c = getContentResolver().query(kids, new String[]{
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE,
                    DocumentsContract.Document.COLUMN_LAST_MODIFIED}, null, null, null);
            while (c != null && c.moveToNext()) {
                String id = c.getString(0), name = c.getString(1), mime = c.getString(2);
                long size = c.getLong(3), mod = c.getLong(4);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (depth < 2) listTree(tree, id, prefix + name + "/", mimePrefix, out, depth + 1);
                } else if (mime != null && mime.startsWith(mimePrefix)) {
                    Uri du = DocumentsContract.buildDocumentUriUsingTree(tree, id);
                    if (out.length() > 1) out.append(',');
                    out.append("{\"uri\":").append(q(du.toString()))
                       .append(",\"name\":").append(q(prefix + name))
                       .append(",\"mime\":").append(q(mime))
                       .append(",\"size\":").append(size)
                       .append(",\"mtime\":").append(mod).append('}');
                }
            }
        } catch (Exception e) {
            Log.w(TAG, e);
        } finally {
            if (c != null) c.close();
        }
    }

    class Bridge {
        @JavascriptInterface public String getFolder() { return prefs.getString("folder", ""); }
        @JavascriptInterface public String getMusic() { return prefs.getString("music", ""); }
        @JavascriptInterface public void clearMusic() { prefs.edit().remove("music").apply(); }

        @JavascriptInterface public void pickFolder(final String which) {
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    startActivityForResult(i, "music".equals(which) ? REQ_MUSIC : REQ_FOLDER);
                }
            });
        }

        @JavascriptInterface public String list(String which) {
            String t = prefs.getString("music".equals(which) ? "music" : "folder", "");
            StringBuilder sb = new StringBuilder("[");
            if (!"music".equals(which)) listKaynak(sb);
            if (t.length() > 0) {
                Uri tree = Uri.parse(t);
                listTree(tree, DocumentsContract.getTreeDocumentId(tree), "",
                        "music".equals(which) ? "audio/" : "video/", sb, 0);
            }
            return sb.append(']').toString();
        }

        @JavascriptInterface public void pickFile() {
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream"});
                    startActivityForResult(i, REQ_FILE);
                }
            });
        }
        @JavascriptInterface public int openOutputIn(String name, String sub) { return open(name, "kaynak".equals(sub) ? KAYNAK : "Movies/KlipHvad"); }
        @JavascriptInterface public int openOutput(String name) { return open(name, "Movies/KlipHvad"); }
        int open(String name, String rel) {
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
                v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                v.put(MediaStore.Video.Media.RELATIVE_PATH, rel);
                v.put(MediaStore.Video.Media.IS_PENDING, 1);
                Uri u = getContentResolver().insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
                Out o = new Out();
                o.uri = u;
                o.pfd = getContentResolver().openFileDescriptor(u, "rw");
                o.ch = new FileOutputStream(o.pfd.getFileDescriptor()).getChannel();
                synchronized (outs) { int id = nextOut++; outs.put(id, o); return id; }
            } catch (Exception e) {
                Log.e(TAG, "openOutput", e);
                return -1;
            }
        }

        @JavascriptInterface public boolean write(int id, double pos, String b64) {
            Out o; synchronized (outs) { o = outs.get(id); }
            if (o == null) return false;
            try {
                byte[] d = Base64.decode(b64, Base64.NO_WRAP);
                ByteBuffer bb = ByteBuffer.wrap(d);
                long p = (long) pos;
                while (bb.hasRemaining()) p += o.ch.write(bb, p);
                return true;
            } catch (Throwable e) {
                Log.e(TAG, "write", e);
                return false;
            }
        }

        @JavascriptInterface public String closeOutput(int id, boolean keep) {
            Out o; synchronized (outs) { o = outs.remove(id); }
            if (o == null) return "";
            try { o.ch.close(); o.pfd.close(); } catch (Exception e) { Log.w(TAG, e); }
            try {
                if (!keep) { getContentResolver().delete(o.uri, null, null); return ""; }
                ContentValues v = new ContentValues();
                v.put(MediaStore.Video.Media.IS_PENDING, 0);
                getContentResolver().update(o.uri, v, null, null);
            } catch (Exception e) { Log.w(TAG, e); }
            return o.uri.toString();
        }

        @JavascriptInterface public void deleteVideo(String uri) {
            try { getContentResolver().delete(Uri.parse(uri), null, null); } catch (Exception e) { Log.w(TAG, e); }
        }

        @JavascriptInterface public void share(final String uri) {
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("video/mp4");
                    i.putExtra(Intent.EXTRA_STREAM, Uri.parse(uri));
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(i, "Del Shorts"));
                }
            });
        }

        @JavascriptInterface public void open(final String uri) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(Uri.parse(uri), "video/mp4");
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivity(i);
                    } catch (Exception e) { Log.w(TAG, e); }
                }
            });
        }

        @JavascriptInterface public void notify(String title, String text) {
            try {
                Intent i = new Intent(MainActivity.this, MainActivity.class);
                i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 0, i, PendingIntent.FLAG_IMMUTABLE);
                Notification.Builder nb = Build.VERSION.SDK_INT >= 26
                        ? new Notification.Builder(MainActivity.this, "kh")
                        : new Notification.Builder(MainActivity.this);
                nb.setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title)
                        .setContentText(text).setAutoCancel(true).setContentIntent(pi);
                ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify((int) (System.currentTimeMillis() & 0xffff), nb.build());
            } catch (Exception e) { Log.w(TAG, e); }
        }

        @JavascriptInterface public String takeCrash() {
            String c = prefs.getString("crash", "");
            prefs.edit().remove("crash").apply();
            return c;
        }
        @JavascriptInterface public long memMB() {
            android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo();
            ((android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE)).getMemoryInfo(mi);
            return mi.totalMem / 1048576L;
        }
        @JavascriptInterface public void openGallery() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        startActivity(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_GALLERY).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    } catch (Exception e) {
                        try { startActivity(new Intent(Intent.ACTION_VIEW, MediaStore.Video.Media.EXTERNAL_CONTENT_URI)); } catch (Exception e2) { Log.w(TAG, e2); }
                    }
                }
            });
        }
        @JavascriptInterface public int sdk() { return Build.VERSION.SDK_INT; }
        @JavascriptInterface public String device() { return Build.MANUFACTURER + " " + Build.MODEL; }
    }

    // ---------- asset + media server on https://klip.local ----------
    class Client extends WebViewClient {
        @Override
        public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
            String why = d.didCrash() ? "renderer-crash" : "renderer-killed (bellek)";
            Log.e(TAG, "render process gone: " + why);
            prefs.edit().putString("crash", why).commit();
            if (web == v) {
                ((android.view.ViewGroup) v.getParent()).removeView(v);
                v.destroy();
                web = null;
                runOnUiThread(new Runnable() { public void run() { setupWeb("?recovered=1"); } });
            }
            return true;
        }
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return !HOST.equals(r.getUrl().getHost());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String path = u.getPath();
            if (path == null || path.equals("/")) path = "/index.html";
            try {
                if (path.startsWith("/media")) return media(u.getQueryParameter("u"), r.getRequestHeaders());
                return asset(path.substring(1));
            } catch (Exception e) {
                Log.w(TAG, "intercept " + path + " " + e);
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", baseHeaders(), null);
            }
        }
    }

    Map<String, String> baseHeaders() {
        HashMap<String, String> h = new HashMap<>();
        h.put("Cross-Origin-Opener-Policy", "same-origin");
        h.put("Cross-Origin-Embedder-Policy", "credentialless");
        h.put("Cross-Origin-Resource-Policy", "cross-origin");
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Cache-Control", "no-cache");
        return h;
    }

    static String mime(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        return "application/octet-stream";
    }

    WebResourceResponse asset(String p) throws IOException {
        InputStream in = getAssets().open("www/" + p);
        String m = mime(p);
        return new WebResourceResponse(m, m.startsWith("text") || m.contains("javascript") ? "utf-8" : null,
                200, "OK", baseHeaders(), in);
    }

    WebResourceResponse media(String uri, Map<String, String> req) throws IOException {
        ContentResolver cr = getContentResolver();
        AssetFileDescriptor afd = cr.openAssetFileDescriptor(Uri.parse(uri), "r");
        long total = afd.getLength();
        FileInputStream fis = afd.createInputStream();
        if (total < 0) total = fis.getChannel().size();
        long start = 0, end = total - 1;
        boolean ranged = false;
        String range = null;
        for (Map.Entry<String, String> e : req.entrySet())
            if (e.getKey().equalsIgnoreCase("range")) range = e.getValue();
        if (range != null && range.startsWith("bytes=")) {
            String[] se = range.substring(6).split("-", -1);
            try {
                if (se[0].length() > 0) start = Long.parseLong(se[0].trim());
                if (se.length > 1 && se[1].trim().length() > 0) end = Math.min(end, Long.parseLong(se[1].trim()));
                ranged = true;
            } catch (NumberFormatException ignored) {}
        }
        if (start > end) start = end;
        fis.getChannel().position(fis.getChannel().position() + start);
        Map<String, String> h = baseHeaders();
        h.put("Accept-Ranges", "bytes");
        h.put("Content-Length", String.valueOf(end - start + 1));
        h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
        return new WebResourceResponse("video/mp4", null, ranged ? 206 : 200, ranged ? "Partial Content" : "OK",
                h, new Limited(fis, end - start + 1));
    }

    static class Limited extends InputStream {
        final InputStream in; long left;
        Limited(InputStream in, long n) { this.in = in; this.left = n; }
        public int read() throws IOException {
            if (left <= 0) return -1;
            int r = in.read(); if (r >= 0) left--; return r;
        }
        public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int r = in.read(b, off, (int) Math.min(len, left));
            if (r > 0) left -= r;
            return r;
        }
        public void close() throws IOException { in.close(); }
    }
}
