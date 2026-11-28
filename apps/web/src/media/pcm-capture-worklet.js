class ArbioStationPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const frameLength = input[0] ? input[0].length : 0;
    if (frameLength === 0) return true;

    const mono = new Float32Array(frameLength);
    let channelCount = 0;
    for (const channel of input) {
      if (!channel || channel.length !== frameLength) continue;
      channelCount += 1;
      for (let index = 0; index < frameLength; index += 1) mono[index] += channel[index];
    }
    if (channelCount === 0) return true;
    for (let index = 0; index < frameLength; index += 1) mono[index] /= channelCount;

    this.port.postMessage(mono.buffer, [mono.buffer]);
    return true;
  }
}

registerProcessor('arbio-station-pcm-capture', ArbioStationPcmCaptureProcessor);
