// Rubber Band offline pitch shift (R3 engine, formants preserved). Works in Node and in a Worker.
export const RB = {
  OptionProcessOffline: 0, OptionEngineFiner: 0x20000000, OptionFormantPreserved: 0x01000000,
  OptionChannelsTogether: 0x10000000, OptionPitchHighQuality: 0x02000000, OptionWindowStandard: 0,
};
export async function pitchShift(Module, channels, sampleRate, semitones, { formants = true, timeRatio = 1, onProgress } = {}) {
  const nCh = channels.length, len = channels[0].length;
  let opts = RB.OptionProcessOffline | RB.OptionEngineFiner | RB.OptionChannelsTogether;
  if (formants) opts |= RB.OptionFormantPreserved;
  const scale = Math.pow(2, semitones / 12);
  const st = Module._rubberband_new(sampleRate, nCh, opts, timeRatio, scale);
  const BLOCK = 8192;
  Module._rubberband_set_expected_input_duration(st, len);
  Module._rubberband_set_max_process_size(st, BLOCK);
  const ptrArr = Module._malloc(nCh * 4);
  const bufs = []; for (let c = 0; c < nCh; c++) bufs.push(Module._malloc(BLOCK * 4));
  const setPtrs = () => { for (let c = 0; c < nCh; c++) Module.HEAPU32[(ptrArr >> 2) + c] = bufs[c]; };
  const load = (off, n) => { for (let c = 0; c < nCh; c++) Module.HEAPF32.set(channels[c].subarray(off, off + n), bufs[c] >> 2); setPtrs(); };
  // study pass
  for (let off = 0; off < len; off += BLOCK) {
    const n = Math.min(BLOCK, len - off); load(off, n);
    Module._rubberband_study(st, ptrArr, n, off + n >= len ? 1 : 0);
    onProgress?.(0.25 * (off + n) / len);
  }
  const outLen = Math.round(len * timeRatio);
  const out = []; for (let c = 0; c < nCh; c++) out.push(new Float32Array(outLen + BLOCK * 4));
  let w = 0;
  const drain = () => {
    let av;
    while ((av = Module._rubberband_available(st)) > 0) {
      const n = Math.min(av, BLOCK); setPtrs();
      const got = Module._rubberband_retrieve(st, ptrArr, n);
      for (let c = 0; c < nCh; c++) {
        const src = Module.HEAPF32.subarray(bufs[c] >> 2, (bufs[c] >> 2) + got);
        if (w + got > out[c].length) { const nb = new Float32Array((w + got) * 2); nb.set(out[c]); out[c] = nb; }
        out[c].set(src, w);
      }
      w += got;
    }
  };
  for (let off = 0; off < len; off += BLOCK) {
    const n = Math.min(BLOCK, len - off); load(off, n);
    Module._rubberband_process(st, ptrArr, n, off + n >= len ? 1 : 0);
    drain();
    onProgress?.(0.25 + 0.75 * (off + n) / len);
    if ((off / BLOCK) % 8 === 0) await new Promise(r => setTimeout(r, 0));
  }
  drain();
  bufs.forEach(b => Module._free(b)); Module._free(ptrArr);
  Module._rubberband_delete(st);
  return out.map(a => { const r = new Float32Array(outLen); r.set(a.subarray(0, Math.min(w, outLen))); return r; });
}
