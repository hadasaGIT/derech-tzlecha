package il.derech.tzlecha;

// מיקום ישירות מה-GPS של אנדרואיד (LocationManager) – בלי שירותי Google Play,
// כדי שיעבוד גם בטלפונים כשרים שאין בהם שירותי גוגל.

import android.Manifest;
import android.content.Context;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "DtLocation", permissions = {
    @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION })
})
public class DtLocationPlugin extends Plugin implements LocationListener {
    private LocationManager lm;
    private long lastGpsAt = 0;

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) { requestPermissionForAlias("location", call, "afterPermission"); return; }
        begin(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) begin(call);
        else call.reject("no permission", "1");
    }

    private void begin(PluginCall call) {
        lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) { call.reject("no location service", "2"); return; }
        boolean gps = lm.isProviderEnabled(LocationManager.GPS_PROVIDER);
        boolean net = lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        if (!gps && !net) { call.reject("location off", "2"); return; }
        lm.removeUpdates(this);
        try {
            if (gps) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 500, 0, this, Looper.getMainLooper());
            if (net) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2000, 0, this, Looper.getMainLooper());
            // מיקום אחרון ידוע – כדי להציג מיד משהו עד שהלוויינים ננעלים
            Location last = gps ? lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) : null;
            if (last == null && net) last = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
            if (last != null) send(last, true);
        } catch (SecurityException e) { call.reject("no permission", "1"); return; }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) { if (lm != null) lm.removeUpdates(this); call.resolve(); }

    @Override
    public void onLocationChanged(Location l) {
        boolean isGps = LocationManager.GPS_PROVIDER.equals(l.getProvider());
        if (isGps) lastGpsAt = SystemClock.elapsedRealtime();
        else if (SystemClock.elapsedRealtime() - lastGpsAt < 5000) return; // כשיש GPS – מתעלמים ממיקום הרשת (פחות מדויק)
        send(l, false);
    }

    private void send(Location l, boolean cached) {
        JSObject o = new JSObject();
        o.put("lat", l.getLatitude());
        o.put("lon", l.getLongitude());
        if (l.hasAccuracy()) o.put("acc", l.getAccuracy());
        if (l.hasSpeed()) o.put("speed", l.getSpeed());
        if (l.hasBearing()) o.put("heading", l.getBearing());
        o.put("time", l.getTime());
        o.put("cached", cached);
        notifyListeners("loc", o);
    }

    @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
    @Override public void onProviderEnabled(String provider) {}
    @Override public void onProviderDisabled(String provider) {}

    @Override
    protected void handleOnDestroy() { if (lm != null) lm.removeUpdates(this); }
}
