// Measurement session: camera or video file -> 10 Hz frames -> worker -> provisional + final results.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Models } from '../engine/estimator';
import type { FromWorker, Snapshot, ToWorker } from '../engine/worker';
import { countCameras, FS, frameSize, Grabber, openCamera, QualityMeter, sampleVideo, type Facing } from './capture';

export type Source = 'camera' | 'file';
export type Phase = 'idle' | 'loading' | 'ready' | 'counting' | 'analyzing' | 'done' | 'error';
export const COUNT_SECONDS = 60;
const MIN_SECONDS = 15;

/** Entry of public/samples/samples.json (and the optional, git-ignored samples.local.json). */
export interface SampleEntry {
  id: string; file: string; title: string; blurb: string; ref: number; kind: 'synthetic' | 'recording';
  truth: string; models?: string; eventCount?: number; cameraRate?: number; fixture?: boolean;
}

export async function loadSamples(): Promise<SampleEntry[]> {
  const get = (u: string) => fetch(u).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const [pub, loc] = await Promise.all([get('samples/samples.json'), get('samples/samples.local.json')]);
  return [...(Array.isArray(loc) ? loc : []), ...(Array.isArray(pub) ? pub : [])];
}

export interface MeasureState {
  phase: Phase; source: Source | null; t: number; T: number;
  provisional: Snapshot | null; result: Snapshot | null; error: string | null; fileName: string | null;
  sample: SampleEntry | null;
  facing: Facing; cameras: number; hints: { dark: boolean; moving: boolean };
}
const initial: MeasureState = {
  phase: 'idle', source: null, t: 0, T: COUNT_SECONDS * FS, provisional: null, result: null, error: null, fileName: null, sample: null,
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
    video.src = src;
  });
}

type Run = { cancelled: boolean; cleanup?: () => void };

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
      w.onerror = (ev) => { ev.preventDefault(); fail('The analysis worker stopped. Try counting again or reload this page.'); };
      w.onmessageerror = () => fail('The analysis result could not be read. Try counting again.');
      w.onmessage = (ev: MessageEvent<FromWorker>) => {
        if (worker.current !== w) return;
        const m = ev.data;
        if (m.type === 'progress') acked.current = m.t;
        else if (m.type === 'provisional') setS((p) => ({ ...p, provisional: m.snap }));
        else if (m.type === 'final') { stopRun(); setS((p) => ({ ...p, phase: 'done', result: m.snap, provisional: m.snap })); }
        else if (m.type === 'error') fail('The analysis failed: ' + m.message);
      };
      worker.current = w;
    }
    return worker.current;
  }, [stopRun]);

  const post = (m: ToWorker, transfer?: Transferable[]) => getWorker().postMessage(m, transfer ?? []);

  const stopCamera = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; };
  const clearFile = () => { if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); objectUrl.current = null; };

  const stopWorker = useCallback(() => {
    stopRun();
    worker.current?.terminate();
    worker.current = null;
  }, [stopRun]);

  const cancel = useCallback(() => {
    stopWorker();
    setS((p) => ({ ...p, phase: p.source ? 'ready' : 'idle', t: 0, provisional: null, result: null }));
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
          ? 'Camera access was blocked. Allow the camera for this page in the browser’s address bar, then try again.'
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No usable camera was found. Connect a camera or analyse a video file instead.'
          : name === 'InsecureContext' ? 'The camera needs a secure (https) connection. Open Tally from its https address.'
          : name === 'NotReadableError' ? 'The camera is in use by another app. Close the other app and try again.'
            : 'The camera could not be started (' + (name || String(e)) + ').',
      });
    }
  }, [beginInput, videoRef]);

  const openFile = useCallback(async (file: File, signal: AbortSignal, sample: MeasureState['sample'] = null) => {
    const v = videoRef.current!;
    objectUrl.current = URL.createObjectURL(file);
    v.muted = true;
    try {
      await loadVideo(v, objectUrl.current, signal);
      if (signal.aborted) return;
      if (v.duration < MIN_SECONDS) throw new Error('short');
      if (!Number.isFinite(v.duration) || v.videoWidth < 64 || v.videoHeight < 64) throw new Error('invalid');
      v.pause();
      v.currentTime = 0;
      setS({ ...initial, phase: 'ready', source: 'file', fileName: file.name, sample,
        T: Math.min(COUNT_SECONDS, Math.floor(v.duration)) * FS });
    } catch (e) {
      if (signal.aborted) return;
      clearFile();
      setS({
        ...initial, phase: 'error',
        error: (e as Error).message === 'short'
          ? `This video is shorter than ${MIN_SECONDS} seconds. Use a recording of at least ${MIN_SECONDS} seconds; 60 seconds is best.`
          : 'This browser cannot play that file. Try an MP4 (H.264) or WebM video.',
      });
    }
  }, [videoRef]);

  const chooseFile = useCallback((file: File) => openFile(file, beginInput()), [openFile, beginInput]);

  const start = useCallback(async (separateDecoder = false) => {
    const v = videoRef.current;
    if (!v || !s.source) return;
    const { W, H } = frameSize(v.videoWidth, v.videoHeight);
    const T = s.T;
    const g = new Grabber(W, H);
    const qm = new QualityMeter();
    const token: Run = { cancelled: false };
    run.current = token;
    acked.current = 0;
    post({ type: 'start', H, W, T, models: sampleModels.current ?? undefined });
    setS((p) => ({ ...p, phase: 'counting', t: 0, provisional: null, result: null, error: null }));
    const send = (k: number, input = v) => {
      const gray = g.grab(input);
      qm.update(gray);
      post({ type: 'frame', gray }, [gray.buffer]);
      const hints = { dark: qm.dark, moving: s.source === 'camera' && qm.moving };
      setS((p) => ({ ...p, t: k + 1, phase: k + 1 >= T ? 'analyzing' : p.phase,
        hints: p.hints.dark === hints.dark && p.hints.moving === hints.moving ? p.hints : hints }));
    };
    if (s.source === 'camera') {
      navigator.wakeLock?.request('screen').then((lock) => {
        if (token.cancelled) void lock.release().catch(() => {});
        else wake.current = lock;
      }).catch(() => {});
      let origin: number | undefined;
      let lastCallback: number | undefined;
      let k = 0;
      let frame = 0;
      let watchdog = 0;
      const fail = (error: string) => {
        stopWorker();
        setS((p) => ({ ...p, phase: 'error', provisional: null, error }));
      };
      const timingError = () => fail('Camera frames arrived too slowly or were interrupted. Try a new minute with a steady camera.');
      const onVisibility = () => {
        if (document.hidden) fail('Counting stopped because the tab was hidden. Keep this tab in view for the whole minute.');
      };
      if (!v.requestVideoFrameCallback) {
        fail('This browser cannot time live camera frames. Use a video file or a current browser.');
        return;
      }
      token.cleanup = () => {
        v.cancelVideoFrameCallback(frame);
        window.clearTimeout(watchdog);
        document.removeEventListener('visibilitychange', onVisibility);
      };
      const tick: VideoFrameRequestCallback = (_now, { mediaTime }) => {
        if (token.cancelled) return;
        const now = performance.now();
        if (lastCallback !== undefined && now - lastCallback > 250) { timingError(); return; }
        lastCallback = now;
        origin ??= mediaTime;
        const elapsed = mediaTime - origin;
        const due = (k + 1) / FS;
        if (elapsed + 1e-6 >= due) {
          // The estimator assumes an evenly sampled series. Never fill a missed slot with a duplicate frame.
          if (elapsed >= due + 1 / FS) { timingError(); return; }
          try { send(k++); } catch { timingError(); return; }
        }
        window.clearTimeout(watchdog);
        if (k < T) {
          watchdog = window.setTimeout(timingError, 1000);
          frame = v.requestVideoFrameCallback(tick);
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      frame = v.requestVideoFrameCallback(tick);
      watchdog = window.setTimeout(timingError, 1000);
    } else {
      // Give the worker a private seek cursor while the visible video runs at the operator's pace.
      const decoder = separateDecoder ? document.createElement('video') : v;
      try {
        if (decoder !== v) {
          decoder.preload = 'auto';
          await loadVideo(decoder, v.currentSrc);
        }
        await sampleVideo(decoder, 0, T, async (k) => {
          while (k - acked.current > 20 && !token.cancelled) await new Promise((r) => setTimeout(r, 15));
          if (!token.cancelled) send(k, decoder);
        }, token);
      } catch {
        if (!token.cancelled) {
          token.cancelled = true;
          releaseWake();
          post({ type: 'cancel' });
          setS((p) => ({ ...p, phase: 'error', error: 'The video stopped decoding. Try an MP4 (H.264) or WebM recording.' }));
        }
      } finally {
        if (decoder !== v) {
          decoder.removeAttribute('src');
          decoder.load();
        }
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.source, s.T, videoRef]);

  const chooseSample = useCallback(async (entry: SampleEntry) => {
    const signal = beginInput();
    try {
      const [vid, mod] = await Promise.all([
        fetch(`samples/${entry.file}`, { signal }).then((r) => { if (!r.ok) throw new Error('missing'); return r.blob(); }),
        entry.models ? fetch(`samples/${entry.models}`, { signal }).then((r) => { if (!r.ok) throw new Error('missing'); return r.json(); }) : Promise.resolve(null),
      ]);
      if (signal.aborted) return;
      sampleModels.current = mod as Models | null;
      await openFile(new File([vid], `Sample · ${entry.title}`, { type: 'video/mp4' }), signal, entry);
    } catch {
      if (signal.aborted) return;
      setS({ ...initial, phase: 'error', error: 'The sample video could not be loaded. Check the connection and try again.' });
    }
  }, [beginInput, openFile]);

  const reset = useCallback(() => {
    setS((p) => ({ ...p, phase: p.source ? 'ready' : 'idle', t: 0, provisional: null, result: null, error: null }));
    const v = videoRef.current;
    if (v && s.source === 'file') {
      v.pause();
      v.playbackRate = 1;
      v.currentTime = 0;
    }
  }, [s.source, videoRef]);

  useEffect(() => () => { input.current?.abort(); stopWorker(); stopCamera(); clearFile(); }, [stopWorker]);

  return { s, chooseCamera, chooseFile, chooseSample, start, cancel, reset };
}
