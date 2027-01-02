package app.smashboard;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.security.MessageDigest;

/**
 * New versions of this app, taken from the main PC. Android itself refuses a file that is not signed with the same key as this app,
 * so another computer on the Wi-Fi cannot slip in something else. Everything here belongs on a background thread.
 */
final class Updater {
  static final String SILENT = "silent", CODE = "code";
  private static final int NO_QUESTION = 2, MUTABLE = 1 << 25;              // PackageInstaller and PendingIntent constants of Android 12

  /** What the main PC offers. quiet: no order and no tap for half an hour. */
  static final class Offer {
    final int code; final String version, sha256; final boolean quiet;
    Offer(JSONObject o) throws Exception { code = o.getInt("code"); version = o.getString("version"); sha256 = o.getString("sha256"); quiet = o.optBoolean("quiet"); }
  }

  private Updater() { }

  static int installedCode(Context c) { try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionCode; } catch (PackageManager.NameNotFoundException e) { return 0; } }
  static String installedVersion(Context c) { try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (PackageManager.NameNotFoundException e) { return "?"; } }

  /** Android 8 and newer: has the person allowed this app to install apps (that is, itself)? */
  static boolean mayInstall(Context c) {
    if (Build.VERSION.SDK_INT < 26) return true;
    try { return (Boolean) PackageManager.class.getMethod("canRequestPackageInstalls").invoke(c.getPackageManager()); } catch (Exception e) { return false; }
  }

  /** From Android 12 an app may replace itself without a question. It also has to be allowed to open again, or the screen would stay empty. */
  static boolean mayUpdateAlone(Context c) { return Build.VERSION.SDK_INT >= 31 && mayInstall(c) && Settings.canDrawOverlays(c); }

  static Offer ask(String host) throws Exception {
    HttpURLConnection c = open(host, "/api/app");
    try {
      if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());    // a main PC from before this feature
      java.util.Scanner s = new java.util.Scanner(c.getInputStream(), "UTF-8").useDelimiter("\\A");
      return new Offer(new JSONObject(s.hasNext() ? s.next() : ""));
    } finally { c.disconnect(); }
  }

  /** Downloads and hands the file to Android, which closes this app when it replaces it. The answer arrives in InstallReceiver. */
  static void install(Context c, String host, Offer offer, boolean silent) throws Exception {
    File file = new File(c.getCacheDir(), "update.apk");
    try {
      download(host, file, offer.sha256);
      PackageInstaller installer = c.getPackageManager().getPackageInstaller();
      PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
      params.setAppPackageName(c.getPackageName()); params.setSize(file.length());
      if (silent) PackageInstaller.SessionParams.class.getMethod("setRequireUserAction", int.class).invoke(params, NO_QUESTION);
      int id = installer.createSession(params);
      PackageInstaller.Session session = installer.openSession(id);
      try {
        OutputStream out = session.openWrite("app", 0, file.length());
        try { InputStream in = new FileInputStream(file); try { copy(in, out, null); } finally { in.close(); } session.fsync(out); } finally { out.close(); }
        Intent answer = new Intent(c, InstallReceiver.class).putExtra(SILENT, silent).putExtra(CODE, offer.code);
        session.commit(PendingIntent.getBroadcast(c, id, answer, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? MUTABLE : 0)).getIntentSender());
      } catch (Exception e) { session.abandon(); throw e; } finally { session.close(); }
      Log.i("SmashBoard", "Installing app version " + offer.version + (silent ? " by itself" : ""));
    } finally { if (!file.delete()) Log.w("SmashBoard", "update file not removed"); }
  }

  private static void download(String host, File to, String sha256) throws Exception {
    HttpURLConnection c = open(host, "/SmashBoard.apk");
    MessageDigest digest = MessageDigest.getInstance("SHA-256");
    try {
      if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
      OutputStream out = new FileOutputStream(to);
      try { copy(c.getInputStream(), out, digest); } finally { out.close(); }
    } finally { c.disconnect(); }
    StringBuilder hex = new StringBuilder(); for (byte b : digest.digest()) hex.append(String.format("%02x", b));
    if (!hex.toString().equals(sha256)) throw new IOException("The download was not complete");
  }

  private static HttpURLConnection open(String host, String path) throws IOException {
    HttpURLConnection c = (HttpURLConnection) new URL("http://" + host + path).openConnection(Proxy.NO_PROXY);
    c.setConnectTimeout(4000); c.setReadTimeout(20000); c.setUseCaches(false); return c;
  }

  private static void copy(InputStream in, OutputStream out, MessageDigest digest) throws IOException {
    byte[] b = new byte[16384]; int n;
    while ((n = in.read(b)) > 0) { out.write(b, 0, n); if (digest != null) digest.update(b, 0, n); }
  }
}
