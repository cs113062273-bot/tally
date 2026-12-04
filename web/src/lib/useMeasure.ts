// Measurement session: camera or video file -> 10 Hz frames -> worker -> quality-checked result.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Models } from '../engine/estimator';
import type { FromWorker, Snapshot, ToWorker } from '../engine/worker';
import { countCameras, FS, frameSize, Grabber, openCamera, QualityMeter, sampleVideo, VIDEO_PIXELS_UNAVAILABLE, type Facing } from './capture';
import { CameraSampling } from './cameraSampling';
import type { CameraInput, CameraMessage } from './camera.worker';
import type { AgeBand } from './clinical';

export type Source = 'camera' | 'file';
export type Phase = 'idle' | 'loading' | 'ready' | 'counting' | 'analyzing' | 'done' | 'error';
export const COUNT_SECONDS = 60;
const MIN_SECONDS = 15;
const WORKER_TIMEOUT_MS = 25_000;
type TrackProcessor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => { readable: ReadableStream<VideoFrame> };

/** Entry of public/samples/samples.json (and the optional, git-ignored samples.local.json). */
export interface SampleEntry {
  id: string; file: string; title: string; blurb: string; ref: number; kind: 'synthetic' | 'recording';
  truth: string; models?: string; eventCount?: number; fixture?: boolean; exampleAge?: AgeBand;
}

export async function loadSamples(): Promise<SampleEntry[]> {
  const get = (u: string) => fetch(u).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const [pub, loc] = await Promise.all([get('samples/samples.json'), get('samples/samples.local.json')]);
  return [...(Array.isArray(loc) ? loc : []), ...(Array.isArray(pub) ? pub : [])];
}

export interface MeasureState {
  phase: Phase; source: Source | null; t: number; T: number;
  result: Snapshot | null; error: string | null; fileName: string | null;
  sample: SampleEntry | null;
  facing: Facing; cameras: number; hints: { dark: boolean; moving: boolean };
}
const initial: MeasureState = {
  phase: 'idle', source: null, t: 0, T: COUNT_SECONDS * FS, result: null, error: null, fileName: null, sample: null,
  facing: 'environment', cameras: 1, hints: { dark: false, moving: false },
};

function loadVideo(video: HTMLVideoElement, src: string, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const loaded = () => settle();
    const failed = () => settle(new Error('decode'));
    const timer = window.setTimeout(failed, 10000);
    function settle(error?: Error) {
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', loaded);
      video.removeEventListener('error', failed);
      signal?.removeEventListener('abort', failed);
      if (error) reject(error);
      else resolve();
    }
    video.addEventListener('loadeddata', loaded);
    video.addEventListener('error', failed);
    signal?.addEventListener('abort', failed, { once: true });
    video.preload = 'auto';
    video.src = src;
  });
}

type Run = { cancelled: boolean; cleanup?: () => void; workerTimer?: number };

export function useMeasure(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const [s, setS] = useState<MeasureState>(initial);
  const worker = useRef<Worker | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const run = useRef<Run>({ cancelled: false });
  const input = useRef<AbortController | null>(null);
  const acked = useRef(0);
  const objectUrl = useRef<string | null>(null);
  const sampleModels = useRef<Models | null>(null);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);
  const releaseWake = () => { wake.current?.release().catch(() => {}); wake.current = null; };
  const stopRun = useCallback(() => {
    run.current.cancelled = true;
    window.clearTimeout(run.current.workerTimer);
    run.current.cleanup?.();
    releaseWake();
  }, []);

  const getWorker = useCallback(() => {
    if (!worker.current) {
      const w = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
      const fail = (message: string) => {
        if (worker.current !== w) return;
        stopRun();
        w.terminate();
        worker.current = null;
        setS((p) => ({ ...p, phase: 'error', error: message }));
      };
      const watch = () => {
        window.clearTimeout(run.current.workerTimer);
        run.current.workerTimer = window.setTimeout(() => fail('Analysis timed out. Retry or count by hand.'), WORKER_TIMEOUT_MS);
      };
      w.onerror = (ev) => { ev.preventDefault(); fail('The analysis worker stopped. Try counting again or reload this page.'); };
      w.onmessageerror = () => fail('The analysis result could not be read. Try counting again.');
      w.onmessage = (ev: MessageEvent<FromWorker>) => {
        if (worker.current !== w) return;
        const m = ev.data;
        if (m.type === 'progress') { acked.current = m.t; watch(); }
        else if (m.type === 'final') {
          stopRun();
          w.terminate();
          worker.current = null;
          setS((p) => ({ ...p, phase: 'done', result: m.snap }));
        }
        else if (m.type === 'error') fail('Analysis stopped. Try again.');
      };
      worker.current = w;
      watch();
    }
    return worker.current;
  }, [stopRun]);

  const post = useCallback((m: ToWorker, transfer?: Transferable[]) => {
    getWorker().postMessage(m, transfer ?? []);
  }, [getWorker]);

  const stopCamera = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; };
  const clearFile = () => { if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); objectUrl.current = null; };

  const stopWorker = useCallback(() => {
    stopRun();
    worker.current?.terminate();
    worker.current = null;
  }, [stopRun]);

  const cancel = useCallback(() => {
    stopWorker();
    setS((p) => ({ ...p, phase: p.source ? 'ready' : 'idle', t: 0, result: null }));
  }, [stopWorker]);

  const beginInput = useCallback(() => {
    input.current?.abort();
    const controller = new AbortController();
    input.current = controller;
    stopWorker();
    stopCamera();
    clearFile();
    sampleModels.current = null;
    const v = videoRef.current!;
    v.pause();
    v.srcObject = null;
    v.removeAttribute('src');
    v.load();
    setS({ ...initial, phase: 'loading' });
    return controller.signal;
  }, [stopWorker, videoRef]);

  const clearSource = useCallback(() => {
    beginInput();
    setS(initial);
  }, [beginInput]);

  const chooseCamera = useCallback(async (facing: Facing = 'environment') => {
    const signal = beginInput();
    try {
      const ms = await openCamera(facing);
      if (signal.aborted) { ms.getTracks().forEach((t) => t.stop()); return; }
      stream.current = ms;
      const v = videoRef.current!;
      v.srcObject = ms;
      v.muted = true;
      await v.play();
      const cameras = await countCameras();
      if (!signal.aborted) setS({ ...initial, phase: 'ready', source: 'camera', facing, cameras });
    } catch (e) {
      if (signal.aborted) return;
      stopCamera();
      const name = (e as DOMException)?.name;
      setS({
        ...initial, phase: 'error',
        error: name === 'NotAllowedError'
          ? 'Camera access was blocked. Allow camera access in your browser and try again.'
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No camera found. Connect a camera or open a video file.'
          : name === 'InsecureContext' ? 'Open Tally over HTTPS to use the camera.'
          : name === 'NotReadableError' ? 'The camera is in use by another app. Close the other app and try again.'
            : 'The camera could not start. Try again or open a video file.',
      });
    }
  }, [beginInput, videoRef]);

  const openVideo = useCallback(async (url: string, fileName: string, signal: AbortSignal, sample: MeasureState['sample'] = null) => {
    const v = videoRef.current!;
    v.muted = true;
    try {
      await loadVideo(v, url, signal);
      if (signal.aborted) return;
      if (v.duration < MIN_SECONDS) throw new Error('short');
      if (!Number.isFinite(v.duration) || v.videoWidth < 64 || v.videoHeight < 64) throw new Error('invalid');
      v.pause();
      v.currentTime = 0;
      const frames = Math.min(COUNT_SECONDS, Math.floor(v.duration)) * FS;
      setS({ ...initial, phase: 'ready', source: 'file', fileName, sample, T: frames });
      return frames;
    } catch (e) {
      if (signal.aborted) return;
      clearFile();
      setS({
        ...initial, phase: 'error',
        error: (e as Error).message === 'short'
          ? `Use a video at least ${MIN_SECONDS} seconds long. Age-based results require 60 seconds.`
          : 'This browser cannot play that file. Try an MP4 (H.264) or WebM video.',
      });
    }
  }, [videoRef]);

  const chooseFile = useCallback((file: File) => {
    const signal = beginInput();
    const url = URL.createObjectURL(file);
    objectUrl.current = url;
    return openVideo(url, file.name, signal);
  }, [openVideo, beginInput]);

  const runCount = useCallback(async (source: Source, T: number, separateDecoder: boolean) => {
    const v = videoRef.current;
    if (!v) return;
    const { W, H } = frameSize(v.videoWidth, v.videoHeight);
    const g = new Grabber(W, H);
    const qm = new QualityMeter();
    const token: Run = { cancelled: false };
    run.current = token;
    acked.current = 0;
    try {
      post({ type: 'start', H, W, T, models: sampleModels.current ?? undefined });
    } catch {
      stopWorker();
      setS((p) => ({ ...p, phase: 'error', error: 'Analysis could not start. Retry or count by hand.' }));
      return;
    }
    setS((p) => ({ ...p, phase: 'counting', t: 0, result: null, error: null, hints: initial.hints }));
    const send = (k: number, gray: Float32Array) => {
      qm.update(gray);
      post({ type: 'frame', gray }, [gray.buffer]);
      const hints = { dark: qm.dark, moving: source === 'camera' && qm.moving };
      setS((p) => ({ ...p, t: k + 1, phase: k + 1 >= T ? 'analyzing' : p.phase,
        hints: p.hints.dark === hints.dark && p.hints.moving === hints.moving ? p.hints : hints }));
    };
    if (source === 'camera') {
      navigator.wakeLock?.request('screen').then((lock) => {
        if (token.cancelled) void lock.release().catch(() => {});
        else wake.current = lock;
      }).catch(() => {});
      let watchdog = 0;
      let releaseCapture = () => {};
      const fail = (error: string) => {
        stopWorker();
        setS((p) => ({ ...p, phase: 'error', error }));
      };
      const timingError = () => fail('Camera frames arrived too slowly or were interrupted. Try a new minute with a steady camera.');
      const onVisibility = () => {
        if (document.hidden) fail('Counting stopped because the tab was hidden. Keep this tab in view for the whole minute.');
      };
      const track = stream.current?.getVideoTracks()[0];
      token.cleanup = () => {
        releaseCapture();
        window.clearTimeout(watchdog);
        document.removeEventListener('visibilitychange', onVisibility);
        track?.removeEventListener('ended', timingError);
      };
      const resetWatchdog = (finished = false) => {
        window.clearTimeout(watchdog);
        if (!finished) watchdog = window.setTimeout(timingError, 1000);
      };
      track?.addEventListener('ended', timingError, { once: true });
      document.addEventListener('visibilitychange', onVisibility);
      const Processor = (window as Window & { MediaStreamTrackProcessor?: TrackProcessor }).MediaStreamTrackProcessor;
      if (track && Processor && typeof OffscreenCanvas !== 'undefined') {
        const clone = track.clone();
        let capture: Worker | undefined;
        try {
          // The bridge forwards native frames to the worker. Buffer a brief UI stall before dropping any.
          const { readable } = new Processor({ track: clone, maxBufferSize: 24 });
          const reader = readable.getReader();
          releaseCapture = () => {
            clone.stop();
            void reader.cancel().catch(() => {});
            capture?.terminate();
          };
          capture = new Worker(new URL('./camera.worker.ts', import.meta.url), { type: 'module' });
          capture.onmessage = ({ data }: MessageEvent<CameraMessage>) => {
            if (token.cancelled) return;
            if (data.type === 'interrupted') {
              if (data.reason === VIDEO_PIXELS_UNAVAILABLE) fail(data.reason);
              else timingError();
              return;
            }
            send(data.index, data.gray);
            resetWatchdog(data.index + 1 === T);
          };
          capture.onerror = (event) => { event.preventDefault(); timingError(); };
          capture.onmessageerror = timingError;
          capture.postMessage({ type: 'start', width: W, height: H, frames: T } satisfies CameraInput);
          const captureWorker = capture;
          void (async () => {
            try {
              while (!token.cancelled) {
                const { value: frame, done } = await reader.read();
                if (done) {
                  if (!token.cancelled) timingError();
                  return;
                }
                if (token.cancelled) { frame.close(); return; }
                try {
                  captureWorker.postMessage({ type: 'frame', frame } satisfies CameraInput, [frame]);
                } catch (error) {
                  frame.close();
                  throw error;
                }
              }
            } catch {
              if (!token.cancelled) timingError();
            } finally {
              reader.releaseLock();
            }
          })();
          resetWatchdog();
          return;
        } catch {
          releaseCapture();
          clone.stop();
        }
      }
      if (!v.requestVideoFrameCallback) {
        fail('This browser cannot time live camera frames. Use a video file or a current browser.');
        return;
      }
      const sampler = new CameraSampling(T);
      let frame = 0;
      releaseCapture = () => v.cancelVideoFrameCallback(frame);
      const tick: VideoFrameRequestCallback = (_now, { mediaTime }) => {
        if (token.cancelled) return;
        try {
          sampler.push(mediaTime, () => g.grab(v), send);
        } catch (error) {
          if (error instanceof Error && error.message === VIDEO_PIXELS_UNAVAILABLE) fail(error.message);
          else timingError();
          return;
        }
        resetWatchdog(sampler.done);
        if (!sampler.done) frame = v.requestVideoFrameCallback(tick);
      };
      frame = v.requestVideoFrameCallback(tick);
      resetWatchdog();
    } else {
      // Give the worker a private seek cursor while the visible video runs at the operator's pace.
      const decoder = separateDecoder ? document.createElement('video') : v;
      try {
        if (decoder !== v) {
          const controller = new AbortController();
          token.cleanup = () => controller.abort();
          decoder.preload = 'auto';
          await loadVideo(decoder, v.currentSrc, controller.signal);
        }
        await sampleVideo(decoder, 0, T, async (k) => {
          while (k - acked.current > 20 && !token.cancelled) await new Promise((r) => setTimeout(r, 15));
          if (!token.cancelled) send(k, g.grab(decoder));
        }, token);
      } catch (error) {
        if (!token.cancelled) {
          stopWorker();
          const message = error instanceof Error && error.message === VIDEO_PIXELS_UNAVAILABLE
            ? error.message : 'The video stopped decoding. Try an MP4 (H.264) or WebM recording.';
          setS((p) => ({ ...p, phase: 'error', error: message }));
        }
      } finally {
        if (decoder !== v) {
          decoder.removeAttribute('src');
          decoder.load();
        }
      }
    }
  }, [post, stopWorker, videoRef]);

  const start = (separateDecoder = false) => {
    if (s.source) void runCount(s.source, s.T, separateDecoder);
  };

  const startManualCamera = () => {
    const track = stream.current?.getVideoTracks()[0];
    if (s.source !== 'camera' || !track || track.readyState !== 'live') return;
    stopWorker();
    const token: Run = { cancelled: false };
    run.current = token;
    const started = performance.now();
    const fail = () => {
      stopRun();
      setS((p) => ({ ...p, phase: 'error', error: 'Observation interrupted. Start a new minute.' }));
    };
    const onVisibility = () => { if (document.hidden) fail(); };
    const timer = window.setInterval(() => {
      const t = Math.min(s.T, Math.floor((performance.now() - started) * FS / 1000));
      if (t >= s.T) stopRun();
      setS((p) => ({ ...p, t, phase: t >= s.T ? 'done' : 'counting' }));
    }, 100);
    token.cleanup = () => {
      window.clearInterval(timer);
      track.removeEventListener('ended', fail);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    track.addEventListener('ended', fail, { once: true });
    document.addEventListener('visibilitychange', onVisibility);
    setS((p) => ({ ...p, phase: 'counting', t: 0, result: null, error: null }));
  };

  const chooseSample = useCallback(async (entry: SampleEntry, playPreview = true) => {
    const signal = beginInput();
    try {
      const mod = entry.models ? await fetch(`samples/${entry.models}`, { signal }).then((r) => {
        if (!r.ok) throw new Error('missing');
        return r.json();
      }) : null;
      if (signal.aborted) return;
      sampleModels.current = mod as Models | null;
      const frames = await openVideo(`samples/${entry.file}`, `Sample · ${entry.title}`, signal, entry);
      if (!frames || !entry.exampleAge || signal.aborted) return;
      if (playPreview) void videoRef.current?.play().catch(() => {});
      void runCount('file', frames, true);
    } catch {
      if (signal.aborted) return;
      setS({ ...initial, phase: 'error', error: 'The sample video could not be loaded. Check the connection and try again.' });
    }
  }, [beginInput, openVideo, runCount, videoRef]);

  const reset = useCallback(() => {
    if (s.source === 'camera' && !stream.current?.getVideoTracks().some((track) => track.readyState === 'live')) {
      void chooseCamera(s.facing);
      return;
    }
    setS((p) => ({ ...p, phase: p.source ? 'ready' : 'idle', t: 0, result: null, error: null, hints: initial.hints }));
    const v = videoRef.current;
    if (v && s.source === 'file') {
      v.pause();
      v.playbackRate = 1;
      v.currentTime = 0;
    }
  }, [chooseCamera, s.facing, s.source, videoRef]);

  useEffect(() => () => { input.current?.abort(); stopWorker(); stopCamera(); clearFile(); }, [stopWorker]);

  return { s, chooseCamera, chooseFile, chooseSample, clearSource, start, startManualCamera, cancel, reset };
}
