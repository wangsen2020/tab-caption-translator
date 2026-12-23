import { pipeline, env } from '@huggingface/transformers';
import { getModelSpec } from '../core/config.js';
import { resolveWasmThreadConfig } from '../core/wasm-threads.js';

let envConfigured = false;
let resolvedThreadCfg = { numThreads: 1, candidates: [1], isolated: false };

export function configureTransformersEnv() {
  if (envConfigured) return resolvedThreadCfg;
  envConfigured = true;
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  env.useWasmCache = false;
  resolvedThreadCfg = resolveWasmThreadConfig();
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.numThreads = resolvedThreadCfg.numThreads;
    env.backends.onnx.wasm.proxy = false;
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
      env.backends.onnx.wasm.wasmPaths = {
        mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.mjs'),
        wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.wasm')
      };
    }
  }
  if (env.backends?.onnx?.webgpu) {
    delete env.backends.onnx.webgpu.powerPreference;
  }
  // Windows Chromium logs crbug.com/369219127 whenever ORT's internal binding forwards powerPreference
  if (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent || '') && navigator.gpu?.requestAdapter) {
    const origRequestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    if (!navigator.gpu.__tctWrapped) {
      navigator.gpu.requestAdapter = (options) => {
        if (options && typeof options === 'object' && 'powerPreference' in options) {
          const rest = { ...options };
          delete rest.powerPreference;
          return Object.keys(rest).length > 0 ? origRequestAdapter(rest) : origRequestAdapter();
        }
        return origRequestAdapter(options);
      };
      navigator.gpu.__tctWrapped = true;
    }
  }
}

export async function probeWebGpuAdapter() {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return { available: false, reason: 'navigator.gpu unavailable' };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return { available: false, reason: 'requestAdapter() returned null' };
    }
    const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo().catch(() => ({})) : {});
    return {
      available: true,
      vendor: info?.vendor || '',
      architecture: info?.architecture || '',
      description: info?.description || info?.device || 'WebGPU Adapter'
    };
  } catch (err) {
    return { available: false, reason: err?.message || 'WebGPU probe error' };
  }
}

export class AsrEngine {
  constructor() {
    this.transcriber = null;
    this.loadedModelId = '';
    this.loadedDevice = '';
    this.loadingPromise = null;
    this.queue = Promise.resolve();
    this.webgpuInfo = null;
    this.wasmThreads = 1;
  }

  async ensureLoaded(modelId, devicePreference = 'webgpu', onProgress = null) {
    const threadCfg = configureTransformersEnv();
    this.wasmThreads = threadCfg.numThreads;

    if (
      this.transcriber &&
      this.loadedModelId === modelId &&
      (devicePreference === 'wasm' ? this.loadedDevice === 'wasm' : true)
    ) {
      return {
        modelId: this.loadedModelId,
        deviceUsed: this.loadedDevice,
        webgpuInfo: this.webgpuInfo
      };
    }

    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    this.loadingPromise = (async () => {
      const spec = getModelSpec(modelId);
      const gpuProbe = await probeWebGpuAdapter();
      this.webgpuInfo = gpuProbe;

      let chosenDevice = devicePreference === 'webgpu' && gpuProbe.available ? 'webgpu' : 'wasm';
      const tryOrder = chosenDevice === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'];
      let lastErr = null;

      for (const dev of tryOrder) {
        try {
          if (onProgress) {
            onProgress({
              phase: 'loading',
              modelId: spec.id,
              device: dev,
              percent: 0,
              file: ''
            });
          }

          if (this.transcriber && typeof this.transcriber.dispose === 'function') {
            await this.transcriber.dispose().catch(() => {});
          }
          this.transcriber = null;

          const dtype = dev === 'webgpu' ? spec.dtypeWebgpu : spec.dtypeWasm;
          this.transcriber = await pipeline('automatic-speech-recognition', spec.id, {
            device: dev,
            dtype,
            progress_callback: (ev) => {
              if (!onProgress || !ev) return;
              if (ev.status === 'progress' || ev.status === 'done' || ev.status === 'initiate') {
                onProgress({
                  phase: 'downloading',
                  modelId: spec.id,
                  device: dev,
                  percent: typeof ev.progress === 'number' ? Math.round(ev.progress) : ev.status === 'done' ? 100 : 0,
                  file: ev.file || ''
                });
              }
            }
          });
          this.loadedModelId = spec.id;
          this.loadedDevice = dev;
          if (onProgress) {
            onProgress({
              phase: 'ready',
              modelId: spec.id,
              device: dev,
              percent: 100,
              file: ''
            });
          }
          return {
            modelId: this.loadedModelId,
            deviceUsed: this.loadedDevice,
            webgpuInfo: this.webgpuInfo
          };
        } catch (err) {
          lastErr = err;
          // If multi-threaded WASM fails to initialize, retry once in single-threaded mode
          if (dev === 'wasm' && env.backends?.onnx?.wasm && env.backends.onnx.wasm.numThreads > 1) {
            try {
              env.backends.onnx.wasm.numThreads = 1;
              this.wasmThreads = 1;
              const dtype = spec.dtypeWasm;
              this.transcriber = await pipeline('automatic-speech-recognition', spec.id, {
                device: 'wasm',
                dtype
              });
              this.loadedModelId = spec.id;
              this.loadedDevice = 'wasm';
              return {
                modelId: this.loadedModelId,
                deviceUsed: this.loadedDevice,
                webgpuInfo: this.webgpuInfo
              };
            } catch (retryErr) {
              lastErr = retryErr;
            }
          }
        }
      }

      throw lastErr || new Error(`Failed to load ASR model ${spec.id}`);
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  transcribe(audioFloat32, options = {}) {
    const task = async () => {
      const modelId = options.modelId || this.loadedModelId || 'onnx-community/moonshine-tiny-ONNX';
      const devicePref = options.devicePreference || 'webgpu';
      await this.ensureLoaded(modelId, devicePref, options.onProgress || null);

      const spec = getModelSpec(this.loadedModelId);
      const inferOpts = spec.multilingual
        ? options.whisperLanguage && options.whisperLanguage !== 'auto'
          ? {
              language: options.whisperLanguage,
              task: 'transcribe'
            }
          : { task: 'transcribe' }
        : undefined;

      const t0 = performance.now();
      const output = inferOpts ? await this.transcriber(audioFloat32, inferOpts) : await this.transcriber(audioFloat32);
      const durationMs = Math.round(performance.now() - t0);
      const text = output && typeof output.text === 'string' ? output.text.trim() : '';
      return {
        text,
        durationMs,
        modelId: this.loadedModelId,
        deviceUsed: this.loadedDevice,
        webgpuInfo: this.webgpuInfo
      };
    };

    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  async dispose() {
    if (this.transcriber && typeof this.transcriber.dispose === 'function') {
      await this.transcriber.dispose().catch(() => {});
    }
    this.transcriber = null;
    this.loadedModelId = '';
    this.loadedDevice = '';
    this.loadingPromise = null;
  }
}
