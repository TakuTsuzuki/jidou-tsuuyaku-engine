#!/usr/bin/env python3
"""WAV(PCM16)の秒単位RMSを出す。T80-①のEC A/B判定用。"""
import struct, math, sys, os

def analyze(path: str) -> None:
    d = open(path, 'rb').read()
    i, rate, data = 12, 16000, None
    while i + 8 <= len(d):
        cid = d[i:i + 4]
        sz = struct.unpack('<I', d[i + 4:i + 8])[0]
        if cid == b'fmt ':
            rate = struct.unpack('<I', d[i + 12:i + 16])[0]
        if cid == b'data':
            data = d[i + 8:i + 8 + sz]
            break
        i += 8 + sz
    if not data:
        print(f'{path}: data チャンクなし')
        return
    n = len(data) // 2
    peak = voiced = total = 0
    per_sec = []
    for s in range(0, n - rate, rate):
        chunk = struct.unpack(f'<{rate}h', data[s * 2:(s + rate) * 2])
        rms = math.sqrt(sum(v * v for v in chunk) / rate)
        peak = max(peak, rms)
        total += 1
        if rms > 200:
            voiced += 1
        per_sec.append(int(rms))
    print(f'{os.path.basename(path)}')
    print(f'  {n / rate:.1f}秒 / 有声{voiced}秒 / 最大RMS {int(peak)} (フルスケール比 {peak / 32768 * 100:.1f}%)')
    print(f'  秒別RMS: {per_sec}')

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print('usage: wav-level.py <wav>...')
        raise SystemExit(64)
    for p in sys.argv[1:]:
        analyze(p)
