package il.derech.voicetest

// אפליקציית ניסיון: זיהוי פקודות קוליות בעברית בלי אינטרנט ובלי שירותי גוגל.
// מודל: ivrit-ai/zipformer2-66m-streaming-he (CC BY 4.0), מנוע: sherpa-onnx (Apache 2.0).
// בודקים: דיוק ברכב, זמן תגובה וצריכת זיכרון – לפני שמכניסים ל"דרך צלחה".

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioFormat
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.BatteryManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Debug
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.getFeatureConfig
import kotlin.concurrent.thread

class MainActivity : Activity() {
    private val rate = 16000
    private var recognizer: OnlineRecognizer? = null
    @Volatile private var listening = false
    private lateinit var status: TextView
    private lateinit var live: TextView
    private lateinit var result: TextView
    private lateinit var history: TextView
    private lateinit var button: Button
    private lateinit var alwaysBtn: Button
    private lateinit var battery: TextView
    @Volatile private var always = false
    private val log = ArrayList<String>()
    private val tone by lazy { ToneGenerator(AudioManager.STREAM_MUSIC, 90) }

    // פקודה -> צורות שאנשים אומרים
    private val commands = linkedMapOf(
        "נווט הביתה" to listOf("נווט הביתה", "סע הביתה", "הביתה", "קח אותי הביתה"),
        "נווט לעבודה" to listOf("נווט לעבודה", "סע לעבודה", "לעבודה"),
        "תחנת דלק" to listOf("תחנת דלק", "דלק", "לתדלק", "תדלוק"),
        "בית כנסת" to listOf("בית כנסת", "להתפלל", "מניין", "מנין"),
        "עצור ניווט" to listOf("עצור ניווט", "סיים ניווט", "עצור", "סיים"),
        "השתק" to listOf("השתק", "שקט", "תשתוק"),
        "הפעל קול" to listOf("הפעל קול", "קול", "תדבר"),
        "דרך אחרת" to listOf("דרך אחרת", "מסלול אחר", "מסלול חלופי"),
        "זמני היום" to listOf("זמני היום", "זמנים", "מתי שקיעה"),
        "כמה זמן נשאר" to listOf("כמה זמן נשאר", "מתי מגיעים", "כמה עוד"),
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) // בבדיקה: המסך דלוק, כדי שההאזנה לא תיעצר
        if (checkSelfPermissionCompat()) loadModel() else requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
    }

    private fun checkSelfPermissionCompat() =
        Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    override fun onRequestPermissionsResult(code: Int, perms: Array<String>, res: IntArray) {
        if (res.isNotEmpty() && res[0] == PackageManager.PERMISSION_GRANTED) loadModel()
        else status.text = "בלי הרשאת מיקרופון אי אפשר לבדוק. יש לאשר בהגדרות הטלפון ולפתוח מחדש."
    }

    private fun buildUi() {
        val dp = resources.displayMetrics.density
        fun tv(size: Float, bold: Boolean = false, color: Int = Color.rgb(20, 24, 31)) = TextView(this).apply {
            textSize = size; setTextColor(color); gravity = Gravity.RIGHT
            if (bold) typeface = Typeface.DEFAULT_BOLD
            setPadding(0, (6 * dp).toInt(), 0, (6 * dp).toInt())
        }
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding((18 * dp).toInt(), (18 * dp).toInt(), (18 * dp).toInt(), (18 * dp).toInt())
            setBackgroundColor(Color.rgb(246, 247, 249))
        }
        col.addView(tv(22f, true).apply { text = "ישראל – העוזר הקולי" })
        col.addView(tv(14f, color = Color.rgb(90, 98, 110)).apply { text = "גרסת ניסיון של העוזר הקולי של \"דרך צלחה\". עובד בלי אינטרנט ובלי שירותי גוגל. אפשר לומר גם \"ישראל, נווט הביתה\"." })
        status = tv(15f).apply { text = "טוען את מודל הזיהוי…" }
        col.addView(status)
        button = Button(this).apply {
            text = "רגע, טוען…"; textSize = 24f; isEnabled = false; setTextColor(Color.WHITE)
            background = GradientDrawable().apply { cornerRadius = 40 * dp; setColor(Color.rgb(35, 87, 232)) }
            minHeight = (88 * dp).toInt()
            setOnClickListener { if (listening) stopListening() else startListening() }
        }
        col.addView(button, LinearLayout.LayoutParams(-1, (96 * dp).toInt()).apply { topMargin = (10 * dp).toInt(); bottomMargin = (10 * dp).toInt() })
        alwaysBtn = Button(this).apply {
            text = "👂  האזנה תמידית (כמו סירי): כבויה"; textSize = 18f; isEnabled = false; setTextColor(Color.WHITE)
            background = GradientDrawable().apply { cornerRadius = 40 * dp; setColor(Color.rgb(22, 160, 133)) }
            setOnClickListener { if (always) stopAlways() else startAlways() }
        }
        col.addView(alwaysBtn, LinearLayout.LayoutParams(-1, (72 * dp).toInt()).apply { bottomMargin = (6 * dp).toInt() })
        col.addView(tv(14f, color = Color.rgb(90, 98, 110)).apply { text = "במצב האזנה תמידית אומרים \"ישראל\" ואז את הפקודה, למשל \"ישראל, נווט הביתה\". צליל קצר = שמעתי את השם." })
        battery = tv(14f, color = Color.rgb(90, 98, 110))
        col.addView(battery)
        col.addView(tv(13f, color = Color.rgb(90, 98, 110)).apply { text = "מה נשמע:" })
        live = tv(20f).apply { text = "—" }
        col.addView(live)
        result = tv(26f, true).apply { text = "" }
        col.addView(result)
        col.addView(tv(16f, true).apply { text = "פקודות לנסות:" })
        col.addView(tv(15f).apply { text = commands.keys.joinToString(" · ") })
        col.addView(tv(16f, true).apply { text = "ניסיונות אחרונים:" })
        history = tv(14f).apply { text = "עוד אין" }
        col.addView(history)
        setContentView(ScrollView(this).apply { addView(col) })
    }

    private fun loadModel() {
        thread {
            val t0 = SystemClock.elapsedRealtime()
            try {
                val cfg = OnlineRecognizerConfig(
                    featConfig = getFeatureConfig(sampleRate = rate, featureDim = 80),
                    modelConfig = OnlineModelConfig(
                        transducer = OnlineTransducerModelConfig(
                            encoder = "he/encoder.int8.onnx", decoder = "he/decoder.int8.onnx", joiner = "he/joiner.int8.onnx",
                        ),
                        tokens = "he/tokens.txt", numThreads = 2, modelType = "zipformer2",
                        modelingUnit = "bpe", bpeVocab = "he/bpe.vocab",
                    ),
                    // מילים צפויות (השם והפקודות) מקבלות עדיפות על מילים שנשמעות דומה
                    decodingMethod = "modified_beam_search", maxActivePaths = 4,
                    hotwordsFile = "he/hotwords.txt", hotwordsScore = 2.0f,
                    // סוף פקודה: חצי שנייה של שקט אחרי דיבור
                    endpointConfig = EndpointConfig(
                        rule1 = EndpointRule(false, 3.0f, 0.0f),
                        rule2 = EndpointRule(true, 0.6f, 0.0f),
                        rule3 = EndpointRule(false, 0.0f, 8.0f),
                    ),
                    enableEndpoint = true,
                )
                recognizer = OnlineRecognizer(assetManager = assets, config = cfg)
                val ms = SystemClock.elapsedRealtime() - t0
                runOnUiThread {
                    status.text = "המודל נטען ב-${"%.1f".format(ms / 1000.0)} שניות · זיכרון: ${memMb()} מגה"
                    button.isEnabled = true; button.text = "🎤  לחצו ודברו"; alwaysBtn.isEnabled = true
                }
            } catch (e: Throwable) {
                runOnUiThread { status.text = "שגיאה בטעינת המודל: ${e.message}" }
            }
        }
    }

    private fun memMb() = Debug.getPss() / 1024

    private fun startListening() {
        val rec = recognizer ?: return
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val audio = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, min * 4)
        } catch (e: Throwable) { status.text = "המיקרופון לא זמין: ${e.message}"; return }
        if (audio.state != AudioRecord.STATE_INITIALIZED) { status.text = "המיקרופון לא זמין"; audio.release(); return }
        listening = true
        live.text = "…"; result.text = ""
        button.text = "⏹  מקשיב… (לחיצה לעצירה)"
        audio.startRecording()
        thread {
            val stream = rec.createStream()
            val buf = ShortArray(rate / 10) // 100 מ"ש
            var text = ""
            var lastChange = SystemClock.elapsedRealtime()
            val started = SystemClock.elapsedRealtime()
            while (listening) {
                val n = audio.read(buf, 0, buf.size)
                if (n <= 0) continue
                stream.acceptWaveform(FloatArray(n) { buf[it] / 32768f }, sampleRate = rate)
                while (rec.isReady(stream)) rec.decode(stream)
                val t = rec.getResult(stream).text.trim()
                if (t != text) { text = t; lastChange = SystemClock.elapsedRealtime(); runOnUiThread { live.text = if (t.isEmpty()) "…" else t } }
                if (rec.isEndpoint(stream) && text.isNotEmpty()) break
                if (SystemClock.elapsedRealtime() - started > 10000) break // לא יותר מ-10 שניות
            }
            val decided = SystemClock.elapsedRealtime()
            stream.release()
            audio.stop(); audio.release()
            listening = false
            val (cmd, score) = match(text)
            // זמן תגובה: מהמילה האחרונה שזוהתה ועד ההחלטה
            val reaction = decided - lastChange
            runOnUiThread {
                button.text = "🎤  לחצו ודברו"
                result.setTextColor(if (cmd != null) Color.rgb(26, 127, 55) else Color.rgb(200, 40, 40))
                result.text = if (cmd != null) "✓ $cmd" else if (text.isEmpty()) "לא נשמע דיבור" else "✗ לא זוהתה פקודה"
                val line = "\"${text.ifEmpty { "—" }}\" ← ${cmd ?: "לא זוהה"} (${(score * 100).toInt()}%) · ${"%.1f".format(reaction / 1000.0)} ש' · ${memMb()} מגה"
                log.add(0, line); if (log.size > 12) log.removeAt(log.size - 1)
                history.text = log.joinToString("\n")
            }
        }
    }

    private fun stopListening() { listening = false }

    // ---------- האזנה תמידית: מקשיבים כל הזמן ומחכים לשם "ישראל" ----------
    private fun batteryPct() = (getSystemService(BATTERY_SERVICE) as BatteryManager).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
    private fun hasWake(t: String) = norm(t).split(" ").any { it == "ישראל" || (it.length in 4..6 && similarity(it, "ישראל") >= 0.75) }
    private fun afterWake(t: String): String { val w = norm(t).split(" "); val i = w.indexOfFirst { it == "ישראל" || similarity(it, "ישראל") >= 0.75 }; return if (i < 0) "" else w.drop(i + 1).joinToString(" ") }

    private fun startAlways() {
        val rec = recognizer ?: return
        if (listening) return
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val audio = try { AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, min * 4) }
            catch (e: Throwable) { status.text = "המיקרופון לא זמין: ${e.message}"; return }
        if (audio.state != AudioRecord.STATE_INITIALIZED) { status.text = "המיקרופון לא זמין"; audio.release(); return }
        always = true; button.isEnabled = false
        alwaysBtn.text = "👂  האזנה תמידית: פועלת (לחיצה לכיבוי)"
        val bat0 = batteryPct(); val t0 = SystemClock.elapsedRealtime()
        var wakes = 0; var cmds = 0
        audio.startRecording()
        thread {
            var stream = rec.createStream()
            val buf = ShortArray(rate / 10)
            var awakeUntil = 0L      // אחרי "ישראל" לבד – מחכים לפקודה 6 שניות
            var beeped = false       // צליל אחד לכל משפט
            var lastUi = 0L
            var lastBat = 0L
            while (always) {
                val n = audio.read(buf, 0, buf.size)
                if (n <= 0) continue
                stream.acceptWaveform(FloatArray(n) { buf[it] / 32768f }, sampleRate = rate)
                while (rec.isReady(stream)) rec.decode(stream)
                val text = rec.getResult(stream).text.trim()
                val now = SystemClock.elapsedRealtime()
                if (!beeped && hasWake(text)) { beeped = true; wakes++; tone.startTone(ToneGenerator.TONE_PROP_BEEP, 150); awakeUntil = now + 6000; runOnUiThread { result.setTextColor(Color.rgb(35, 87, 232)); result.text = "שמעתי – מה לעשות?" } }
                if (now - lastUi > 300) { lastUi = now; runOnUiThread { live.text = text.ifEmpty { "…" } } }
                if (rec.isEndpoint(stream) || text.length > 60) {
                    if (text.isNotEmpty()) {
                        val awake = hasWake(text) || now < awakeUntil
                        val cmdText = if (hasWake(text)) afterWake(text) else text
                        if (awake && cmdText.isNotEmpty()) {
                            val (cmd, score) = match(cmdText)
                            if (cmd != null) { cmds++; tone.startTone(ToneGenerator.TONE_PROP_ACK, 200) }
                            awakeUntil = 0
                            runOnUiThread {
                                result.setTextColor(if (cmd != null) Color.rgb(26, 127, 55) else Color.rgb(200, 40, 40))
                                result.text = if (cmd != null) "✓ $cmd" else "✗ לא זוהתה פקודה"
                                log.add(0, "👂 \"$text\" ← ${cmd ?: "לא זוהה"} (${(score * 100).toInt()}%)"); if (log.size > 12) log.removeAt(log.size - 1)
                                history.text = log.joinToString("\n")
                            }
                        }
                    }
                    rec.reset(stream); beeped = false
                }
                if (now - lastBat > 30000 || lastBat == 0L) { lastBat = now; runOnUiThread {
                    val min2 = (now - t0) / 60000.0
                    battery.text = "סוללה: ${bat0}% ← ${batteryPct()}% אחרי ${"%.1f".format(min2)} דק' · התעוררויות: $wakes · פקודות: $cmds · זיכרון: ${memMb()} מגה"
                } }
            }
            stream.release(); audio.stop(); audio.release()
            runOnUiThread { alwaysBtn.text = "👂  האזנה תמידית (כמו סירי): כבויה"; button.isEnabled = true }
        }
    }

    private fun stopAlways() { always = false }

    // התאמה סלחנית: מנקים סימנים, משווים לכל הצורות לפי מרחק עריכה
    private fun norm(s: String) = s.replace(Regex("[^\\u05D0-\\u05EA ]"), " ").replace(Regex("\\s+"), " ").trim()
        .replace("ך", "כ").replace("ם", "מ").replace("ן", "נ").replace("ף", "פ").replace("ץ", "צ")

    private fun match(raw: String): Pair<String?, Double> {
        val t = norm(raw); if (t.isEmpty()) return null to 0.0
        var best: String? = null; var bestScore = 0.0
        for ((cmd, forms) in commands) for (f in forms) {
            val p = norm(f)
            val s = if (t.contains(p) && p.length >= 3) 1.0 else similarity(t, p)
            if (s > bestScore) { bestScore = s; best = cmd }
        }
        return (if (bestScore >= 0.7) best else null) to bestScore
    }

    private fun similarity(a: String, b: String): Double {
        val d = Array(a.length + 1) { IntArray(b.length + 1) }
        for (i in 0..a.length) d[i][0] = i
        for (j in 0..b.length) d[0][j] = j
        for (i in 1..a.length) for (j in 1..b.length)
            d[i][j] = minOf(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1)
        return 1.0 - d[a.length][b.length].toDouble() / maxOf(a.length, b.length)
    }

    override fun onDestroy() { listening = false; always = false; recognizer?.release(); super.onDestroy() }
}
