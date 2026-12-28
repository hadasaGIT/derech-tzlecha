package il.derech.tzlecha;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DtLocationPlugin.class); // מיקום בלי שירותי גוגל
        super.onCreate(savedInstanceState);
    }
}
