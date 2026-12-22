# בדיקת הבנה אוטומטית: מתמללים כל קטע ומשווים לטקסט
import json, sys, os, re
from faster_whisper import WhisperModel
out = sys.argv[1]
log = json.load(open(os.path.join(out, 'log.json')))
limit = int(sys.argv[3]) if len(sys.argv) > 3 else 120
chk = [e for e in log if e['key'].startswith('p')] + [e for e in log if e['key'].startswith('s')][:limit - 37]
m = WhisperModel(sys.argv[2], device='cpu', compute_type='int8')
norm = lambda s: re.sub(r'[^\u05D0-\u05EA ]', '', s).replace('  ', ' ').strip()
for e in chk:
    segs, _ = m.transcribe(os.path.join(out, e['key'] + '.mp3'), language='he', beam_size=1)
    e['asr'] = ' '.join(s.text for s in segs).strip()
    a, b = set(norm(e['text']).split()), set(norm(e['asr']).split())
    e['match'] = round(len(a & b) / max(1, len(a)), 2)
json.dump(log, open(os.path.join(out, 'log.json'), 'w'), ensure_ascii=False, indent=0)
print('avg word match', round(sum(e['match'] for e in chk) / len(chk), 3))
