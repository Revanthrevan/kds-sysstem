package app.smashboard;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Finds the main PC: asks every address of this device's own network whether Smash Board answers there. */
final class Finder {
  static final int PORT = 3100;

  private Finder() { }

  /** True if Smash Board answers at "address:port". */
  static boolean answers(String host, int timeoutMs) { return answers(host, timeoutMs, ""); }

  /** about: what this device tells the main PC about itself, as a query, or nothing. */
  static boolean answers(String host, int timeoutMs, String about) {
    HttpURLConnection c = null;
    try {
      c = (HttpURLConnection) new URL("http://" + host + "/ping" + about).openConnection(Proxy.NO_PROXY);
      c.setConnectTimeout(timeoutMs); c.setReadTimeout(timeoutMs * 2); c.setUseCaches(false); c.setInstanceFollowRedirects(false);
      if (c.getResponseCode() != 200) return false;
      byte[] buffer = new byte[512]; int size = 0, n;
      InputStream in = c.getInputStream();
      while (size < buffer.length && (n = in.read(buffer, size, buffer.length - size)) > 0) size += n;
      return new String(buffer, 0, size, "UTF-8").contains("\"kds\":true");
    } catch (Exception e) {
      return false;                                   // nothing there, or something else
    } finally {
      if (c != null) c.disconnect();
    }
  }

  /** Every Smash Board on this network, as "address:port". Quick first (6 seconds); if nothing answers, once more with patience, because busy Wi-Fi loses some questions. */
  static List<String> search() {
    List<String> found = search(64, 1500);
    return found.isEmpty() && !Thread.currentThread().isInterrupted() ? search(48, 3000) : found;
  }

  private static List<String> search(int workers, final int timeoutMs) {
    final List<String> found = Collections.synchronizedList(new ArrayList<String>());
    ExecutorService pool = Executors.newFixedThreadPool(workers);
    for (final String address : neighbours()) {
      pool.execute(new Runnable() {
        @Override public void run() { if (answers(address + ":" + PORT, timeoutMs)) found.add(address + ":" + PORT); }
      });
    }
    pool.shutdown();
    try { pool.awaitTermination(30, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    pool.shutdownNow();
    List<String> result = new ArrayList<String>(found); Collections.sort(result);
    return result;
  }

  private static Set<String> neighbours() {
    Set<String> all = new LinkedHashSet<String>();
    try {
      for (NetworkInterface net : Collections.list(NetworkInterface.getNetworkInterfaces())) {
        if (!net.isUp() || net.isLoopback() || net.getName().startsWith("rmnet") || net.getName().startsWith("ccmni")) continue;   // not over mobile data
        for (InterfaceAddress a : net.getInterfaceAddresses()) {
          InetAddress own = a.getAddress();
          if (!(own instanceof Inet4Address) || !own.isSiteLocalAddress()) continue;
          String text = own.getHostAddress(), prefix = text.substring(0, text.lastIndexOf('.') + 1);
          for (int i = 1; i < 255; i++) all.add(prefix + i);
        }
      }
    } catch (Exception e) { /* no network: nothing to ask */ }
    return all;
  }

  /** What a person typed, as "address:port", or null. Accepts 192.168.0.5, 192.168.0.5:3100 and http://192.168.0.5:3100/display. */
  static String clean(String typed) {
    String s = typed.trim().toLowerCase(java.util.Locale.ROOT).replaceFirst("^https?://", "").replaceFirst("/.*$", "").replace(',', '.').replace(" ", "");
    if (!s.matches("[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?")) return null;
    return s.contains(":") ? s : s + ":" + PORT;
  }
}
