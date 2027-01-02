package app.smashboard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.util.Log;
import android.widget.Toast;

/** Android's answer to an update. After a success this version is already gone, so mostly problems arrive here. */
public final class InstallReceiver extends BroadcastReceiver {
  @Override public void onReceive(Context c, Intent in) {
    int status = in.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
    boolean silent = in.getBooleanExtra(Updater.SILENT, false);
    if (status == PackageInstaller.STATUS_SUCCESS) return;
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION && !silent) {              // the person pressed "update": show Android's question
      Intent question = in.getParcelableExtra(Intent.EXTRA_INTENT);
      if (question != null) c.startActivity(question.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
      return;
    }
    String why = in.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
    Log.w("SmashBoard", "Update not installed: " + status + " " + why);
    if (silent) {                                                                         // never a question over the orders: this version waits for the menu
      MainActivity.prefs(c).edit().putInt("refused", in.getIntExtra(Updater.CODE, 0)).apply();
      try { c.getPackageManager().getPackageInstaller().abandonSession(in.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)); } catch (RuntimeException e) { /* already closed */ }
    } else if (status != PackageInstaller.STATUS_FAILURE_ABORTED) Toast.makeText(c, "The app was not updated: " + why, Toast.LENGTH_LONG).show();
  }
}
