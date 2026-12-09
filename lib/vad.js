export function rms16le(buffer) {
    if (buffer.length < 2)
        return 0;
    let sum = 0;
    const samples = Math.floor(buffer.length / 2);
    for (let i = 0; i < samples; i += 1) {
        const value = buffer.readInt16LE(i * 2) / 32768;
        sum += value * value;
    }
    return Math.sqrt(sum / samples);
}
export function vadStep(state, level, frameMs, options) {
    const voiced = level >= options.threshold;
    if (voiced) {
        return { state: { speaking: true, silenceFor: 0 }, started: !state.speaking, ended: false };
    }
    if (!state.speaking)
        return { state, started: false, ended: false };
    const silenceFor = state.silenceFor + frameMs;
    if (silenceFor >= options.silenceMs) {
        return { state: { speaking: false, silenceFor: 0 }, started: false, ended: true };
    }
    return { state: { speaking: true, silenceFor }, started: false, ended: false };
}
