# Tab Caption Translator (WebGPU)

> **纯 Chrome MV3 扩展实现网页视频实时语音识别与桌面歌词式翻译字幕** — 无需额外桌面客户端与系统语音包，通过 `chrome.tabCapture` 捕获标签页音频，在 Offscreen Document 中以本地 **WebGPU**（`Moonshine` / `Whisper` + `Transformers.js`）实时转写语音并翻译上屏。

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Manifest: MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-0f766e.svg)](manifest.json)
[![WebGPU: Moonshine & Whisper](https://img.shields.io/badge/ASR-WebGPU%20%7C%20WASM-1d9bf0.svg)](#可选本地语音模型)

## 界面预览

| 扩展控制弹窗（WebGPU 实时实测） | 网页内 Shadow DOM 悬浮字幕 |
| :---: | :---: |
| ![扩展控制弹窗](assets/screenshots/popup-webgpu.png) | ![网页内悬浮字幕](assets/screenshots/overlay-demo.png) |

## 核心特性

1. **纯浏览器捕获标签页音频（不静音透传）**
   - 点击插件弹窗「开启本页实时字幕」，后台通过 `chrome.tabCapture.getMediaStreamId` 在 `Offscreen Document` 获取标签页真实音频流（无视频 CORS 限制）。
   - `AudioContext` 一路透传至扬声器保证视频正常出声，另一路经 `AudioWorklet` 重采样为 `16kHz Mono PCM`。

2. **本地 WebGPU 语音识别（自动回退 CPU WASM）**
   - 集成 `@huggingface/transformers` 与本地打包的 `onnxruntime-web` `.wasm/.mjs`（满足 MV3 `script-src 'self' 'wasm-unsafe-eval'` CSP，不走 CDN 脚本）。
   - 内置轻量 `VadSegmenter`（带 300ms 语音前滚与最长切分保护）与三类常见静音幻觉清洗/重叠去重。
   - 首次下载权重后由浏览器 Cache API 本地持久化缓存。

3. **免 Key 免费翻译 + 本机 Ollama (Qwen3) + 持久化缓存**
   - 默认支持 Google 免费翻译与微软 Edge 免费翻译容灾切换，亦支持切换到本机 **Ollama**（自动走原生 `/api/chat` 且 `think: false`）。
   - 内置 2,000 条 `chrome.storage.local` 持久化 LRU 缓存（大小写/空格归一化），重复台词 0ms 命中。

4. **全屏可见、可拖拽与鼠标穿透悬浮字幕**
   - 通过 Shadow DOM 挂载至页面（监听 `fullscreenchange` 自动迁入全屏元素内），支持自由拖拽记坐标、双语/仅译文/仅原文切换及 `pointer-events: none` 鼠标穿透锁定。

## 可选本地语音模型

| 模型 ID | 适用语言 | 体积参考 | 说明 |
| :--- | :--- | :--- | :--- |
| `onnx-community/moonshine-tiny-ONNX` | 英文 | ~50 MB | 默认推荐，专攻实时短句，WebGPU 热推理 ~270ms |
| `onnx-community/moonshine-base-ONNX` | 英文 | ~120 MB | 更高英语准确率 |
| `onnx-community/whisper-tiny.en` | 英文 | ~65 MB | Whisper 英文轻量版 |
| `onnx-community/whisper-base` | 多语（含英/日/韩等） | ~150 MB | 多语言视频兼容 |

## 本地构建与安装测试步骤

1. **安装依赖并构建扩展产物 `dist/`**：
   ```bash
   git clone https://github.com/wangsen2020/tab-caption-translator.git
   cd tab-caption-translator
   npm install
   npm test
   npm run build
   ```
2. **加载到 Chrome**：
   - 打开 `chrome://extensions/`，开启右上角 **开发者模式**。
   - 点击 **加载已解压的扩展程序**，选择项目下的 **`dist/`** 目录。
3. **快速体验**：
   - 点开插件图标，可先点击 **「测试 WebGPU 模型」** 验证显卡推理与下载进度（首次加载约 50MB 权重并缓存到本地）。
   - 打开任意有声音的英文视频网页（如 X / YouTube / B站），再点击 **「开启本页实时字幕」** 即可。

## 架构概览

```text
Popup (popup.html) ──▶ Background Service Worker (background.js)
                             │  tabCapture streamId + scripting inject
                             ├──▶ Content Shadow DOM Overlay (content-overlay.js)
                             └──▶ Offscreen Document (offscreen.html / offscreen.js)
                                    ├── AudioWorkletNode (16kHz Mono PCM) + Pass-through
                                    ├── VadSegmenter (RMS + pre-roll + silence split)
                                    ├── AsrEngine (WebGPU / WASM Moonshine & Whisper)
                                    ├── TranscriptDeduplicator
                                    └── TranslationService (Google / Edge / Ollama + chrome.storage cache)
```

## 姊妹项目

- 如果你是 **Windows 11 用户** 且希望直接复用系统自带 `LiveCaptions.exe`（零额外模型下载、几乎零显卡占用、同时支持桌面播放器与会议软件），请查看桌面端开源项目：[video-audio-translator](https://github.com/wangsen2020/video-audio-translator)。
