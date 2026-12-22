# אריזת קטעי Noa לאפליקציה: app/voice/noa/index.json, p<N>.<ext>, s/<n>.pack.<ext>
import json, sys, os, shutil
src, sample_path, dst = sys.argv[1:4]
ext = sys.argv[4] if len(sys.argv) > 4 else 'ogg'
PER_BIN = 300
S = json.load(open(sample_path))
shutil.rmtree(dst, ignore_errors=True); os.makedirs(os.path.join(dst, 's'))
phrases = []
for k in S['phrases']:
    f = os.path.join(src, 'p' + k + '.' + ext)
    if os.path.exists(f): shutil.copy(f, os.path.join(dst, 'p' + k + '.' + ext)); phrases.append(int(k))
streets, b, buf, n = {}, 0, bytearray(), 0
for i, name in enumerate(S['streets']):
    f = os.path.join(src, 's%05d.%s' % (i, ext)) if os.path.exists(os.path.join(src, 's%05d.%s' % (i, ext))) else os.path.join(src, 's%03d.%s' % (i, ext))
    if not os.path.exists(f): continue
    data = open(f, 'rb').read()
    streets[name] = [b, len(buf), len(data)]; buf += data; n += 1
    if n % PER_BIN == 0: open(os.path.join(dst, 's', '%d.pack.' % b + ext), 'wb').write(buf); b += 1; buf = bytearray()
if buf: open(os.path.join(dst, 's', '%d.pack.' % b + ext), 'wb').write(buf)
json.dump({'v': 1, 'ext': ext, 'voice': 'Noa (piper-he-noa, thewh1teagle, CC BY 4.0)', 'phrases': phrases, 'streets': streets},
          open(os.path.join(dst, 'index.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
print(len(phrases), 'phrases,', n, 'streets,', b + 1, 'bins')
