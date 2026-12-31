package app.smashboard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** Opens the app when the TV or tablet is switched on, where Android allows it. */
public final class BootReceiver extends BroadcastReceiver {
  @Override public void onReceive(Context context, Intent intent) {
    if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
    boolean open = MainActivity.opensAtStart(context);
    Log.i("SmashBoard", "The device has started. Open the app: " + open);
    if (!open) return;
    try { context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
    catch (RuntimeException e) { Log.w("SmashBoard", "This device does not allow opening at start", e); }
  }
}
