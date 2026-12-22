# דוגמאות להשוואת קולות: Chatterbox Multilingual (MIT) מול Noa בהגדרות חיות יותר
import sys, os, json, subprocess, time
out = sys.argv[1]; which = sys.argv[2]
os.makedirs(out, exist_ok=True)
SENT = [
 "בעוד מאתיים מטר, פנה ימינה לרחוב ז'בוטינסקי.",
 "בעוד חמש מאות מטר, פנה שמאלה לרחוב רבי עקיבא.",
 "בעוד מאה מטר, פנה קלות ימינה לשדרות ירושלים.",
 "בעוד קילומטר, צא ימינה לכביש ארבע.",
 "בעוד מאה וחמישים מטר, בכיכר, צא ביציאה השנייה לרחוב הרב כהנמן.",
 "בעוד שלוש מאות מטר, צא שמאלה לכביש ארבע מאות ארבעים ושלוש.",
 "עכשיו, פנה שמאלה לרחוב רש״י.",
 "בעוד מאתיים מטר, המשך ישר לרחוב חזון איש.",
 "שימו לב, מצלמת מהירות לפניכם.",
 "היעד יהיה לפניך.",
 "הגעת ליעד. נסיעה טובה!",
]
def to_mp3(wav, mp3):
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', wav, '-ac', '1', '-b:a', '64k', mp3], check=True); os.remove(wav)
t0 = time.time()
if which == 'chatterbox':
    import torchaudio as ta, torch
    torch.set_num_threads(os.cpu_count())
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    m = ChatterboxMultilingualTTS.from_pretrained(device='cpu')
    for i, s in enumerate(SENT):
        wav = m.generate(s, language_id='he')
        ta.save(f'{out}/cb{i:02d}.wav', wav, m.sr); to_mp3(f'{out}/cb{i:02d}.wav', f'{out}/cb{i:02d}.mp3')
        print(i, round(time.time() - t0), flush=True)
else:
    import numpy as np, onnxruntime as ort, wave
    from renikud_onnx import G2P
    cfg = json.load(open('models/noa.onnx.json')); idmap = cfg['phoneme_id_map']
    sess = ort.InferenceSession('models/noa.onnx'); g2p = G2P('models/renikud.onnx')
    fix = json.load(open('tools/voice/ipa_fix.json'))
    for i, s in enumerate(SENT):
        ph = g2p.phonemize(s)
        for k, v in fix.items():  # תיקוני הגייה בתוך המשפט
            kp = g2p.phonemize(k)
            if kp in ph: ph = ph.replace(kp, v)
        ids = list(idmap['^']) + list(idmap['_'])
        for ch in ph:
            if ch in idmap: ids += idmap[ch] + idmap['_']
        ids += idmap['$']
        feed = {'input': np.array([ids], dtype=np.int64), 'input_lengths': np.array([len(ids)], dtype=np.int64),
                'scales': np.array([0.85, 1.05, 1.0], dtype=np.float32), 'sid': np.array([0], dtype=np.int64)}
        a = sess.run(None, feed)[0].squeeze(); a = a / max(.01, abs(a).max()) * .9
        with wave.open(f'{out}/noa{i:02d}.wav', 'wb') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050); w.writeframes((a * 32767).astype(np.int16).tobytes())
        to_mp3(f'{out}/noa{i:02d}.wav', f'{out}/noa{i:02d}.mp3')
print('done', round(time.time() - t0), 's')
