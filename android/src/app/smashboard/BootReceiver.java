package app.smashboard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Opens the app when the TV or tablet is switched on, where Android allows it. */
public final class BootReceiver extends BroadcastReceiver {
  @Override public void onReceive(Context context, Intent intent) {
    if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) || !MainActivity.opensAtStart(context)) return;
    try { context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
    catch (RuntimeException e) { android.util.Log.w("SmashBoard", "This device does not allow opening at start", e); }
  }
}
