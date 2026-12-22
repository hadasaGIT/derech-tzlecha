# הפקת קטעי קול בקול Noa (Piper, CC BY 4.0) – רץ בזמן הבנייה בלבד, לא באפליקציה.
# טקסט -> הגייה (renikud, CC BY 4.0) -> מזהי פונמות -> מודל VITS (onnxruntime, MIT) -> wav -> mp3
import json, sys, os, time, wave, subprocess
import numpy as np, onnxruntime as ort
from renikud_onnx import G2P
sys.path.insert(0, os.path.dirname(__file__))
from speak_he import spoken, to_street

model, cfg_path, g2p_path, sample_path, out = sys.argv[1:6]
cfg = json.load(open(cfg_path)); idmap = cfg['phoneme_id_map']; sr = cfg['audio']['sample_rate']
inf = cfg.get('inference', {})
scales = np.array([inf.get('noise_scale', 0.667), inf.get('length_scale', 1.0), inf.get('noise_w', 0.8)], dtype=np.float32)
so = ort.SessionOptions(); so.intra_op_num_threads = os.cpu_count()
sess = ort.InferenceSession(model, so, providers=['CPUExecutionProvider'])
inputs = [i.name for i in sess.get_inputs()]
g2p = G2P(g2p_path)
os.makedirs(out, exist_ok=True)

def ids_of(ph):
    ids = list(idmap['^']) + list(idmap['_'])
    missing = set()
    for ch in ph:
        if ch in idmap: ids += idmap[ch] + idmap['_']
        else: missing.add(ch)
    return ids + list(idmap['$']), missing

# הגייה מתוקנת ביד למשפטים שהממיר האוטומטי טועה בהם (פְּנֵה, קַלּוֹת, הַמְשֵׁךְ, הִגַּעְתָּ...)
IPA = json.load(open(os.path.join(os.path.dirname(__file__), 'ipa_fix.json')))
PREFIX = {'לרחוב ': 'liʁχˈov ', 'לכביש ': 'likvˈiʃ ', 'לשדרות ': 'lisdeʁˈot ', 'לדרך ': 'ledˈeʁeχ ', 'למחלף ': 'lemeχlˈaf ', 'לכיכר ': 'lekikˈaʁ ', 'לסמטת ': 'lesimtˈat '}

def phonemize(text):
    if text in IPA: return IPA[text]
    for pre, ipa in PREFIX.items():
        if text.startswith(pre): return ipa + g2p.phonemize(text[len(pre):])
    return g2p.phonemize(text)

def synth(text, path):
    ph = phonemize(text)
    ids, missing = ids_of(ph)
    feed = {'input': np.array([ids], dtype=np.int64), 'input_lengths': np.array([len(ids)], dtype=np.int64), 'scales': scales}
    if 'sid' in inputs: feed['sid'] = np.array([0], dtype=np.int64)
    t = time.time(); audio = sess.run(None, feed)[0].squeeze(); dt = time.time() - t
    audio = audio / max(0.01, float(np.abs(audio).max())) * 0.9
    pcm = (audio * 32767).astype(np.int16)
    with wave.open(path + '.wav', 'wb') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(pcm.tobytes())
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', path + '.wav', '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse',
                    '-ac', '1', '-b:a', '48k', path + '.mp3'], check=True)
    os.remove(path + '.wav')
    return ph, missing, dt, len(pcm) / sr

S = json.load(open(sample_path)); log = []
jobs = [('p' + k, v) for k, v in S['phrases'].items()] + [('s%03d' % i, to_street(n)) for i, n in enumerate(S['streets'])] + [('c%03d' % i, spoken(n)) for i, n in enumerate(S['cities'])]
tot_a = tot_t = 0
for key, text in jobs:
    ph, missing, dt, dur = synth(text, os.path.join(out, key))
    tot_a += dur; tot_t += dt
    log.append({'key': key, 'text': text, 'ipa': ph, 'missing': ''.join(sorted(missing)), 'sec': round(dur, 2), 'synth': round(dt, 3)})
json.dump(log, open(os.path.join(out, 'log.json'), 'w'), ensure_ascii=False, indent=0)
print(f'{len(jobs)} clips, audio {tot_a:.0f}s, synth {tot_t:.0f}s, RTF {tot_t / tot_a:.3f}')
