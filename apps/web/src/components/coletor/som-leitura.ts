let audio: AudioContext | undefined;

export function iniciarAudioLeitura() {
  if (!('AudioContext' in window)) return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') void audio.resume().catch(() => {});
}

export function tocarLeitura(ok: boolean) {
  if (!audio || audio.state !== 'running') return;
  const tom = audio.createOscillator();
  const volume = audio.createGain();
  const agora = audio.currentTime;
  tom.type = 'sine';
  tom.frequency.setValueAtTime(ok ? 1050 : 280, agora);
  volume.gain.setValueAtTime(0.08, agora);
  volume.gain.exponentialRampToValueAtTime(0.001, agora + (ok ? 0.09 : 0.18));
  tom.connect(volume).connect(audio.destination);
  tom.start();
  tom.stop(agora + (ok ? 0.1 : 0.2));
}
