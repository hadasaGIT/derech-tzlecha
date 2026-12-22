# יצירת קובצי קול בעברית עם espeak-ng (בלי אינטרנט)
import ctypes, wave, sys, espeakng_loader as E
lib = ctypes.cdll.LoadLibrary(E.get_library_path())
AUDIO_OUTPUT_SYNCHRONOUS = 2
SR = lib.espeak_Initialize(AUDIO_OUTPUT_SYNCHRONOUS, 0, E.get_data_path().encode(), 0)
CB = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)
buf = []
def cb(wav, n, ev):
    if wav and n > 0: buf.extend(wav[:n])
    return 0
cbf = CB(cb); lib.espeak_SetSynthCallback(cbf)
lib.espeak_SetVoiceByName(b"he")
lib.espeak_SetParameter(1, 150, 0)  # rate
lib.espeak_SetParameter(3, 55, 0)   # pitch
lib.espeak_TextToPhonemes.restype = ctypes.c_char_p
def phonemes(text):
    p = ctypes.c_char_p(text.encode('utf-8')); pp = ctypes.pointer(p); out = []
    while pp.contents.value:
        r = lib.espeak_TextToPhonemes(pp, 1, 2)  # utf8 in, IPA out
        if r: out.append(r.decode('utf-8'))
    return ' '.join(out)
def synth(text, path):
    buf.clear(); b = text.encode('utf-8')
    lib.espeak_Synth(b, len(b) + 1, 0, 0, 0, 0x1, None, None)  # espeakCHARS_UTF8
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((ctypes.c_short * len(buf))(*buf))
if __name__ == '__main__':
    for t in sys.argv[1:]: print(t, '→', phonemes(t))
