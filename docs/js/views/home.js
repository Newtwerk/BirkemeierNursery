// A simple screen of big buttons, for people set to "Simple screen" in Settings (Rich).
// Today it has one button: record a voice note for Nancy.
import { api } from '../api.js?v=e113c317402a';
import { session } from '../session.js?v=e113c317402a';
import { h, fill, toast, newRequestId } from '../ui.js?v=e113c317402a';

const MAX_SECONDS = 120;

// Plays a voice note (fetched from the server) in an <audio> player.
export async function voicePlayer(id) {
  const { mime, audio } = await api.voiceNote(id);
  const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
  const player = h('audio', { controls: true, preload: 'auto', src: URL.createObjectURL(new Blob([bytes], { type: mime.split(';')[0] })) });
  return player;
}

function recorder(onDone) {
  const box = h('div', { class: 'card voice-card' });
  let stream = null;
  let rec = null;
  let chunks = [];
  let started = 0;
  let timer = null;
  const stopAll = () => {
    clearInterval(timer);
    stream?.getTracks().forEach((t) => t.stop());
  };

  const idle = () => fill(box,
    h('button', { class: 'btn primary home-btn', onclick: start }, '🎤 Add voice note for Nancy'));

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      return toast('This phone or browser can’t record here. Try Safari or Chrome.', 'error');
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return toast('The microphone is turned off for this website. Allow the microphone and try again.', 'error');
    }
    const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported?.(t));
    rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
    chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = review;
    rec.start(1000);
    started = Date.now();
    const clock = h('div', { class: 'rec-clock' }, '0:00');
    timer = setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      if (s >= MAX_SECONDS) rec.state === 'recording' && rec.stop();
    }, 250);
    fill(box,
      h('p', { class: 'rec-live' }, '● Recording… talk now'),
      clock,
      h('p', { class: 'muted small' }, `Up to ${MAX_SECONDS / 60} minutes.`),
      h('button', { class: 'btn danger home-btn', onclick: () => rec.state === 'recording' && rec.stop() }, '■ Stop'));
  }

  function review() {
    const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
    stopAll();
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/mp4' });
    const requestId = newRequestId();
    const send = h('button', { class: 'btn primary home-btn', onclick: async () => {
      send.disabled = true;
      send.textContent = 'Sending…';
      try {
        const audio = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result).split(',')[1]);
          r.onerror = reject;
          r.readAsDataURL(blob);
        });
        await api.createVoiceNote({ audio, mime: blob.type, seconds, request_id: requestId });
        toast('Voice note sent to Nancy');
        onDone?.();
        idle();
      } catch (err) {
        toast(err.message, 'error');
        send.disabled = false;
        send.textContent = '✓ Send to Nancy';
      }
    } }, '✓ Send to Nancy');
    fill(box,
      h('p', {}, `Your voice note (${seconds} second${seconds === 1 ? '' : 's'}). Listen if you like, then send it.`),
      h('audio', { controls: true, src: URL.createObjectURL(blob) }),
      send,
      h('button', { class: 'btn home-btn', onclick: idle }, 'Delete and record again'));
  }

  idle();
  return box;
}

export function homeView() {
  return h('section', { class: 'home' },
    h('h1', {}, `Hi ${session.employee?.name || ''}`),
    recorder());
}
