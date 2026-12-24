// Ensayo: microphone capture worklet. Posts mono blocks with the frame index they started at.
class Rec extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.buf = []; this.port.onmessage = (e) => { this.on = e.data.on; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (this.on && ch) this.port.postMessage({ f: currentFrame, d: new Float32Array(ch) });
    return true;
  }
}
registerProcessor('ensayo-rec', Rec);
