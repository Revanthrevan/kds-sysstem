package app.smashboard;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Shows the kitchen board or the customer TV page of the main PC on the whole screen.
 * The pages come from the main PC, so a new version of Smash Board needs no new app.
 */
public final class MainActivity extends Activity {
  private static final String BOARD = "board", TV = "tv";
  private static final int CHECK_MS = 10000, SEARCH_AGAIN_MS = 10000, LOST_AFTER = 3, OFFER_MS = 60000;           // 3 checks without an answer: look for the PC at another address
  private static final int INK = 0xFFFFFFFF, SOFT = 0xFFB6C0D1, ACCENT = 0xFF0A6FE8, PANEL = 0xFF243049;

  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService worker = Executors.newFixedThreadPool(2);
  private SharedPreferences prefs;
  private Landscape frame;                                             // the window ...
  private FrameLayout root;                                            // ... and what is in it, always wide
  private WebView web;
  private View panel;                                                  // a question or a message over the page; null while the page is visible
  private boolean pageFailed, forgetHistory, visible;
  private long askedOffer;                                             // when the main PC was last asked for a new version of this app
  private int setupStep;                                               // which permission page comes next; 0: not setting up
  private int missed, searchId;                                        // searchId: an answer to an older search is ignored

  static SharedPreferences prefs(Context c) { return c.getSharedPreferences("app", MODE_PRIVATE); }

  static boolean opensAtStart(Context c) {
    String role = prefs(c).getString("role", null);
    if (role == null) return false;
    return Build.VERSION.SDK_INT >= 29 ? Settings.canDrawOverlays(c) : TV.equals(role);
  }

  /** After an update: Android 10 and newer let an app open itself only with this permission. */
  static boolean mayReopen(Context c) { return prefs(c).getString("role", null) != null && (Build.VERSION.SDK_INT < 29 || Settings.canDrawOverlays(c)); }

  // ---------- life of the screen ----------

  @Override protected void onCreate(Bundle state) {
    // follow the device's light or dark setting, so "Auto" in Smash Board's own settings works (exists from Android 10)
    int dayNight = getResources().getIdentifier("Theme.DeviceDefault.DayNight", "style", "android");
    if (dayNight != 0) setTheme(dayNight);
    requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
    super.onCreate(state);
    prefs = prefs(this);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    getWindow().setBackgroundDrawableResource(R.color.background);
    root = new FrameLayout(this);
    frame = new Landscape(this); frame.addView(root);
    setContentView(frame);
    frame.getViewTreeObserver().addOnGlobalLayoutListener(new ViewTreeObserver.OnGlobalLayoutListener() {
      @Override public void onGlobalLayout() { makeRoomForKeyboard(); }
    });
    addWeb();
    if (role() == null) askRole(); else if (host() == null) search(); else openPage();
  }

  @Override protected void onStart() { super.onStart(); visible = true; if (web != null) web.onResume(); main.post(check); }
  @Override protected void onResume() { super.onResume(); if (setupStep > 0) nextSetupStep(); }
  @Override protected void onStop() { visible = false; main.removeCallbacks(check); if (web != null) web.onPause(); super.onStop(); }
  @Override protected void onDestroy() { searchId++; main.removeCallbacksAndMessages(null); worker.shutdownNow(); if (web != null) { root.removeView(web); web.destroy(); web = null; } super.onDestroy(); }
  @Override public void onWindowFocusChanged(boolean focused) { super.onWindowFocusChanged(focused); if (focused) fillScreen(); }

  private void fillScreen() {
    getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
  }

  /** A full-screen window does not shrink for the keyboard by itself, and the field being typed in would be hidden. */
  private void makeRoomForKeyboard() {
    Rect free = new Rect(); frame.getWindowVisibleDisplayFrame(free);
    int full = frame.getRootView().getHeight(), hidden = full - free.bottom, bottom = hidden > full * 0.15 ? hidden : 0;
    // the keyboard comes from the bottom of the window, which is a side of turned content
    int left = frame.angle() == -90 ? bottom : 0, right = frame.angle() == 90 ? bottom : 0, under = frame.angle() == 0 ? bottom : 0;
    if (root.getPaddingLeft() != left || root.getPaddingRight() != right || root.getPaddingBottom() != under) root.setPadding(left, 0, right, under);
  }

  @Override public void onBackPressed() {
    if (panel != null && !pageFailed && role() != null && host() != null) { searchId++; prefs.edit().putBoolean("asked", true).apply(); hidePanel(); }
    else if (panel == null && web != null && web.canGoBack()) web.goBack();
    else if (role() == null) super.onBackPressed();
    else showMenu();
  }

  // ---------- the page ----------

  private String role() { return prefs.getString("role", null); }
  private String host() { return prefs.getString("host", null); }

  @SuppressLint("SetJavaScriptEnabled")
  private void addWeb() {
    web = new WebView(this);
    web.setBackgroundColor(Color.TRANSPARENT);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setUseWideViewPort(true); s.setLoadWithOverviewMode(true); s.setTextZoom(100);
    s.setMediaPlaybackRequiresUserGesture(false);                      // the TV may speak without a first press
    s.setAllowFileAccess(false); s.setAllowContentAccess(false);
    web.setWebChromeClient(new WebChromeClient());
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, String url) { return !isOurs(url); }      // nothing else opens inside the app
      @Override public void onReceivedError(WebView v, int code, String text, String url) { if (isOurs(url)) pageDidNotOpen(); }
      @Override public void onPageFinished(WebView v, String url) {
        if (pageFailed) return;
        if (forgetHistory) { forgetHistory = false; v.clearHistory(); }
        hidePanel();
        offerSetup();
      }
      // Android 8 and newer: the page's process ran out of memory. Without this the whole app would close.
      public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
        if (v == web) { root.removeView(web); web.destroy(); addWeb(); if (host() != null) openPage(); }
        return true;
      }
    });
    root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
  }

  private boolean isOurs(String url) { String host = host(), to = Uri.parse(url).getAuthority(); return host != null && host.equals(to); }

  private void openPage() {
    pageFailed = false; forgetHistory = true; missed = 0;
    if (panel == null) showPanel("Opening Smash Board", null, true);
    web.loadUrl("http://" + host() + (TV.equals(role()) ? "/display?app=1" : "/?app=1"));
  }

  private void pageDidNotOpen() {
    pageFailed = true;
    LinearLayout box = showPanel("The main PC does not answer", "Trying again by itself. Check that the main PC (" + host().replace(":" + Finder.PORT, "") + ") is on, and that this device is on the same Wi-Fi.", true);
    addButton(box, "Search for the main PC", true, new Runnable() { @Override public void run() { search(); } });
    addTyping(box);
  }

  /** Every 10 seconds: is the PC there? The page reconnects by itself after a short loss; this handles a page that never opened and a PC with a new address. */
  private final Runnable check = new Runnable() {
    @Override public void run() {
      main.removeCallbacks(this);
      final String host = host(); final int id = searchId;
      if (host == null || role() == null) return;
      final String about = "?app=" + Updater.installedVersion(MainActivity.this) + "&role=" + role() + "&turned=" + frame.angle();      // shown on the main PC in Settings
      worker.execute(new Runnable() {
        @Override public void run() {
          useShopNetwork();
          final boolean there = Finder.answers(host, 3000, about);
          missed = there ? 0 : missed + 1;
          if (there) lookForUpdate(host);
          final List<String> found = missed >= LOST_AFTER ? Finder.search() : null;
          main.post(new Runnable() {
            @Override public void run() {
              if (!visible) return;
              if (id == searchId && host.equals(host())) {
                if (there && pageFailed) openPage();
                else if (found != null) { missed = 0; if (found.size() == 1 && !found.get(0).equals(host)) use(found.get(0)); }
              }
              main.postDelayed(check, CHECK_MS);
            }
          });
        }
      });
    }
  };

  // ---------- new versions of this app ----------

  /** On the background thread. Installs by itself only when the main PC says that nothing is going on in the shop. */
  private void lookForUpdate(String host) {
    long now = android.os.SystemClock.elapsedRealtime();
    if (askedOffer != 0 && now - askedOffer < OFFER_MS) return;
    askedOffer = now;
    if (!Updater.mayUpdateAlone(this)) return;
    try {
      Updater.Offer offer = Updater.ask(host);
      if (offer.code > Updater.installedCode(this) && offer.quiet && offer.code != prefs.getInt("refused", 0)) Updater.install(this, host, offer, true);
    } catch (Exception e) { android.util.Log.w("SmashBoard", "update", e); }      // tried again later
  }

  private void updateNow() {
    final String host = host();
    if (host == null) return;
    if (!Updater.mayInstall(this)) { openSettings("android.settings.MANAGE_UNKNOWN_APP_SOURCES", "Switch it on for Smash Board, press Back, and choose the update again"); return; }
    Toast.makeText(this, "Looking for a new version", Toast.LENGTH_SHORT).show();
    worker.execute(new Runnable() {
      @Override public void run() {
        String say;
        try {
          Updater.Offer offer = Updater.ask(host);
          if (offer.code <= Updater.installedCode(MainActivity.this)) say = "This is the newest app (" + Updater.installedVersion(MainActivity.this) + ")";
          else { say = mayReopen(MainActivity.this) ? "Updating. Smash Board opens again by itself." : "Updating. Then open Smash Board again."; Updater.install(MainActivity.this, host, offer, Updater.mayUpdateAlone(MainActivity.this)); }
        } catch (Exception e) { android.util.Log.w("SmashBoard", "update", e); say = "No new version could be loaded from the main PC"; }
        final String text = say;
        main.post(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show(); } });
      }
    });
  }

  private boolean aloneReady() { return Build.VERSION.SDK_INT >= 31 ? Updater.mayUpdateAlone(this) : Build.VERSION.SDK_INT < 29 || Settings.canDrawOverlays(this); }
  private String aloneName() { return Build.VERSION.SDK_INT >= 31 ? "Open and update by itself" : "Open when this device starts"; }

  /** Once, on the first start: both permissions in one go. */
  private void offerSetup() {
    if (prefs.getBoolean("asked", false) || aloneReady()) return;
    LinearLayout box = showPanel(aloneName() + "?", "Android shows a page for each permission. Switch on Smash Board there and press Back. You do this once.", false);
    addButton(box, "Set up", true, new Runnable() { @Override public void run() { startSetup(); } });
    addButton(box, "Not now", false, new Runnable() { @Override public void run() { prefs.edit().putBoolean("asked", true).apply(); hidePanel(); } });
  }

  private void startSetup() { prefs.edit().putBoolean("asked", true).apply(); hidePanel(); setupStep = 1; nextSetupStep(); }

  private void nextSetupStep() {
    int step = setupStep++;
    if (step == 1 && !Settings.canDrawOverlays(this)) { if (openSettings(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, "1. Find Smash Board, switch it on, then press Back")) return; step = setupStep++; }
    if (step <= 2 && Build.VERSION.SDK_INT >= 31 && !Updater.mayInstall(this)) { setupStep = 3; if (openSettings("android.settings.MANAGE_UNKNOWN_APP_SOURCES", "2. Switch on Smash Board, then press Back")) return; }
    setupStep = 0;
    Toast.makeText(this, aloneReady() ? "Done. Smash Board now does this by itself." : "Not switched on. You can try again with the Back button.", Toast.LENGTH_LONG).show();
  }

  private boolean openSettings(String page, String help) {
    try { startActivity(new Intent(page, Uri.parse("package:" + getPackageName()))); Toast.makeText(this, help, Toast.LENGTH_LONG).show(); return true; }
    catch (ActivityNotFoundException e) { Toast.makeText(this, "This device has no such page. Look in its Settings > Apps > Special access.", Toast.LENGTH_LONG).show(); return false; }
  }

  /** With mobile data on and a Wi-Fi without internet, Android would send everything to mobile data, where the main PC does not exist. */
  private void useShopNetwork() {
    if (Build.VERSION.SDK_INT < 23) return;
    try {
      ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
      NetworkCapabilities now = cm.getNetworkCapabilities(cm.getActiveNetwork());
      Network shop = null;
      if (now == null || now.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
        for (Network n : cm.getAllNetworks()) {
          NetworkCapabilities c = cm.getNetworkCapabilities(n);
          if (c != null && (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) shop = n;
        }
      }
      cm.bindProcessToNetwork(shop);
    } catch (RuntimeException e) { android.util.Log.w("SmashBoard", "network", e); }
  }

  // ---------- questions ----------

  private void askRole() {
    LinearLayout box = showPanel("What is this screen for?", "You can change it later with the Back button.", false);
    addButton(box, "Kitchen board", true, new Runnable() { @Override public void run() { setRole(BOARD); } });
    addButton(box, "Customer TV", false, new Runnable() { @Override public void run() { setRole(TV); } });
  }

  private void setRole(String role) {
    prefs.edit().putString("role", role).apply();
    if (host() == null) search(); else { hidePanel(); openPage(); }
  }

  private void search() {
    final int id = ++searchId;
    showPanel("Looking for the main PC", "This takes a few seconds.", true);
    worker.execute(new Runnable() {
      @Override public void run() {
        useShopNetwork();
        final List<String> found = Finder.search();
        main.post(new Runnable() { @Override public void run() { if (id == searchId) searched(found); } });
      }
    });
  }

  private void searched(List<String> found) {
    if (found.size() == 1) { use(found.get(0)); return; }
    LinearLayout box;
    if (found.isEmpty()) {
      box = showPanel("The main PC was not found", "Searching again by itself. Meanwhile, check:\n1. Is the main PC on, and does Smash Board run there?\n2. Is this device on the same Wi-Fi as the main PC?\nThe address is on the main PC in Settings > Screens & Connection.", false);
      addButton(box, "Search again", true, new Runnable() { @Override public void run() { search(); } });
    } else {
      box = showPanel("Which one is the main PC?", "Smash Board answers at more than one address.", false);
      for (final String host : found) addButton(box, host.replace(":" + Finder.PORT, ""), true, new Runnable() { @Override public void run() { use(host); } });
    }
    addTyping(box);
    keepSearching(searchId);
  }

  /** The Wi-Fi or the main PC may come later than this device: look again and again while the question is on the screen. */
  private void keepSearching(final int id) {
    main.postDelayed(new Runnable() {
      @Override public void run() {
        if (id != searchId) return;
        if (!visible) { keepSearching(id); return; }
        worker.execute(new Runnable() {
          @Override public void run() {
            useShopNetwork();
            final List<String> found = Finder.search();
            main.post(new Runnable() { @Override public void run() { if (id == searchId) { if (found.size() == 1) use(found.get(0)); else keepSearching(id); } } });
          }
        });
      }
    }, SEARCH_AGAIN_MS);
  }

  private void use(String host) { searchId++; prefs.edit().putString("host", host).apply(); openPage(); main.removeCallbacks(check); main.postDelayed(check, CHECK_MS); }

  private void addTyping(LinearLayout box) {
    final EditText field = new EditText(this);
    field.setHint("Or type the address, e.g. 192.168.0.5"); field.setHintTextColor(SOFT); field.setTextColor(INK); field.setTextSize(18); field.setSingleLine(true);
    field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI); field.setImeOptions(EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
    field.setPadding(dp(16), 0, dp(16), 0); field.setBackground(shape(PANEL));
    final Runnable connect = new Runnable() { @Override public void run() { connect(field.getText().toString()); } };
    field.setOnEditorActionListener(new TextView.OnEditorActionListener() {
      @Override public boolean onEditorAction(TextView v, int action, KeyEvent e) { if (e != null && e.getAction() != KeyEvent.ACTION_DOWN) return true; connect.run(); return true; }
    });
    box.addView(field, row());
    addButton(box, "Connect", false, connect);
  }

  private void connect(String typed) {
    final String host = Finder.clean(typed);
    if (host == null) { Toast.makeText(this, "Type the address like 192.168.0.5", Toast.LENGTH_LONG).show(); return; }
    ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(root.getWindowToken(), 0);
    final int id = ++searchId;
    showPanel("Connecting to " + host.replace(":" + Finder.PORT, ""), null, true);
    worker.execute(new Runnable() {
      @Override public void run() {
        useShopNetwork();
        final boolean there = Finder.answers(host, 4000);
        main.post(new Runnable() {
          @Override public void run() {
            if (id != searchId) return;
            if (there) use(host);
            else { searched(new ArrayList<String>()); Toast.makeText(MainActivity.this, "Smash Board does not answer at " + host, Toast.LENGTH_LONG).show(); }
          }
        });
      }
    });
  }

  private void showMenu() {
    final List<String> names = new ArrayList<String>(); final List<Runnable> jobs = new ArrayList<Runnable>();
    final boolean tv = TV.equals(role());
    names.add(tv ? "Change to kitchen board" : "Change to customer TV"); jobs.add(new Runnable() { @Override public void run() { setRole(tv ? BOARD : TV); } });
    names.add("Search for the main PC again"); jobs.add(new Runnable() { @Override public void run() { search(); } });
    if (!aloneReady()) { names.add(aloneName()); jobs.add(new Runnable() { @Override public void run() { startSetup(); } }); }
    names.add("Update this app (now " + Updater.installedVersion(this) + ")"); jobs.add(new Runnable() { @Override public void run() { updateNow(); } });
    names.add("Close Smash Board"); jobs.add(new Runnable() { @Override public void run() { finish(); } });
    new AlertDialog.Builder(this).setTitle("Smash Board").setItems(names.toArray(new String[0]), new DialogInterface.OnClickListener() {
      @Override public void onClick(DialogInterface d, int i) { jobs.get(i).run(); }
    }).show();
  }

  // ---------- building the panel ----------

  private LinearLayout showPanel(String title, String text, boolean busy) {
    hidePanel();
    LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL); box.setPadding(dp(24), dp(32), dp(24), dp(32));
    TextView head = new TextView(this); head.setText(title); head.setTextColor(INK); head.setTextSize(28); head.setTypeface(head.getTypeface(), android.graphics.Typeface.BOLD); box.addView(head);
    if (text != null) { TextView t = new TextView(this); t.setText(text); t.setTextColor(SOFT); t.setTextSize(17); t.setLineSpacing(0, 1.2f); t.setPadding(0, dp(8), 0, 0); box.addView(t); }
    if (busy) { ProgressBar p = new ProgressBar(this); LinearLayout.LayoutParams at = new LinearLayout.LayoutParams(dp(40), dp(40)); at.topMargin = dp(20); box.addView(p, at); }
    ScrollView scroll = new ScrollView(this); scroll.setFillViewport(false);
    int width = Math.min(dp(520), getResources().getDisplayMetrics().widthPixels);
    scroll.addView(box, new FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT));
    FrameLayout cover = new FrameLayout(this); cover.setBackgroundColor(0xFF101827); cover.setClickable(true);
    cover.addView(scroll, new FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
    root.addView(cover, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    panel = cover;
    return box;
  }

  private void hidePanel() { if (panel != null) { root.removeView(panel); panel = null; if (web != null) web.requestFocus(); } }

  private void addButton(LinearLayout box, String text, boolean primary, final Runnable job) {
    Button b = new Button(this); b.setText(text); b.setAllCaps(false); b.setTextSize(19); b.setTextColor(INK); b.setStateListAnimator(null);
    StateListDrawable look = new StateListDrawable(); int color = primary ? ACCENT : PANEL;
    GradientDrawable focused = shape(color); focused.setStroke(dp(3), Color.WHITE);                        // the remote control needs to show where it is
    look.addState(new int[] { android.R.attr.state_pressed }, focused); look.addState(new int[] { android.R.attr.state_focused }, focused); look.addState(new int[0], shape(color));
    b.setBackground(look);
    b.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { job.run(); } });
    box.addView(b, row());
    if (primary && !root.isInTouchMode()) b.requestFocus();
  }

  private LinearLayout.LayoutParams row() { LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)); p.topMargin = dp(16); return p; }
  private GradientDrawable shape(int color) { GradientDrawable d = new GradientDrawable(); d.setColor(color); d.setCornerRadius(dp(14)); return d; }
  private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
