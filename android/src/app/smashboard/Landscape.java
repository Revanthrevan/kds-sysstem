package app.smashboard;

import android.app.Activity;
import android.content.res.Configuration;
import android.os.Build;
import android.view.Surface;
import android.view.View;
import android.view.ViewGroup;

/**
 * Always wide. The app asks Android for landscape (AndroidManifest.xml), but some tablets have a setting that ignores it and hand over a tall window.
 * Then the content is turned inside that window, so that it looks as if the screen had never rotated. Touches are turned along by Android.
 */
final class Landscape extends ViewGroup {
  private final Activity activity;
  private int angle;                                                   // 0: Android did what was asked

  Landscape(Activity activity) { super(activity); this.activity = activity; }

  int angle() { return angle; }

  private int wanted() {
    if (getResources().getConfiguration().orientation != Configuration.ORIENTATION_PORTRAIT || sharesScreen()) return 0;
    // undo what Android did to the picture. On a phone, whose normal position is tall, either way is right.
    return activity.getWindowManager().getDefaultDisplay().getRotation() == Surface.ROTATION_90 ? -90 : 90;
  }

  /** Two apps side by side: the person chose that shape. */
  private boolean sharesScreen() {
    if (Build.VERSION.SDK_INT < 24) return false;
    try { return (Boolean) Activity.class.getMethod("isInMultiWindowMode").invoke(activity); } catch (Exception e) { return false; }
  }

  @Override protected void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); requestLayout(); }

  @Override protected void onMeasure(int w, int h) {
    int width = MeasureSpec.getSize(w), height = MeasureSpec.getSize(h);
    angle = wanted();
    for (int i = 0; i < getChildCount(); i++) {
      getChildAt(i).measure(MeasureSpec.makeMeasureSpec(angle == 0 ? width : height, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(angle == 0 ? height : width, MeasureSpec.EXACTLY));
    }
    setMeasuredDimension(width, height);
  }

  @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
    for (int i = 0; i < getChildCount(); i++) {
      View v = getChildAt(i); int w = v.getMeasuredWidth(), h = v.getMeasuredHeight(), x = (r - l - w) / 2, y = (b - t - h) / 2;
      v.layout(x, y, x + w, y + h);
      v.setPivotX(w / 2f); v.setPivotY(h / 2f); v.setRotation(angle);
    }
  }
}
