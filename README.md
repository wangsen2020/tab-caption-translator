# CapTrans · Chrome 网页视频实时双语字幕

[Chrome 应用商店](https://chromewebstore.google.com/detail/ijfpfogbpcoojfffemngbaiffigffmdd) · 本地构建版本 **0.9.2**，公开版本以商店为准。

CapTrans 优先使用可读取的原生字幕，也可以在本机通过 Moonshine 或 Whisper 识别语音，支持双语对照、仅原文和仅译文。在线翻译会发送字幕文本，音频留在本机。详见[隐私说明](PRIVACY.md)。

## 0.9.2 本地识别与流式翻译优化

- 配置 `COOP/COEP` 响应头解锁 `SharedArrayBuffer` 多线程 WASM 推理，保留单线程自动回退。
- 引入前置 `Silero VAD v5`（`~2.2MB`）静音/BGM 过滤，抑制 Whisper/Moonshine 在无语音或背景音乐下的幻觉输出。
- 将 `ElementAudioCapturer` 迁移至 `AudioWorkletNode`，消除 `ScriptProcessorNode` 废弃警告。
- 新增运行时 `MemoryGuard` 内存监控，在长时播放达到阈值后自动回收模型以防 OOM。
- 本地 Ollama 翻译启用 `stream: true` 流式增量上屏，并收紧 `sentence` 模式切段与缓冲等待时间，显著降低首字上屏延迟。

## 0.8.0 三语界面与字幕

- 界面默认跟随浏览器，支持简体中文、英语和西班牙语，其他语言回退到英语。可在弹窗独立切换界面语言。
- 翻译目标可选简体中文、英语或西班牙语，默认简体中文。切换界面语言会保留翻译目标。仅显示原文时暂停翻译。
- 音频语言选择中文或西班牙语会自动切换到多语 Whisper Base。使用自动识别时，请为非英语音频选择多语模型。首次使用需要下载模型。

## 0.7.1 视频内字幕

- 在 X 和 LinkedIn 点击视频右上角的字幕按钮。绿色表示正在监听，橙色表示等待播放或连接音频。点击另一条视频的按钮切换，再次点击当前按钮停止。
- 循环播放、拖动进度条、再次开启同一视频字幕时，可按播放时间复用本地记录。可识别的视频最多共保存 12,000 条字幕。「清空缓存」同时清除文本翻译缓存和视频字幕时间轴。
- 原文和译文共用字号，可调整背景透明度。「全屏时按比例放大字幕」默认关闭。
- 首次识别有延迟。音乐、口音和音量会影响结果，缓存会保留误识别。部分受保护的视频或嵌入式播放器可能无法提供音频。

![CapTrans 实际播放器和字幕设置](tools/store-listing/screenshots/shot-3-in-video.jpg)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Manifest: MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-0f766e.svg)](manifest.json)
[![WebGPU: Moonshine & Whisper](https://img.shields.io/badge/ASR-WebGPU%20%7C%20WASM-1d9bf0.svg)](#可选本地语音模型)

## 界面预览

| 扩展控制弹窗（WebGPU 实时实测） | 网页内 Shadow DOM 悬浮字幕 |
| :---: | :---: |
| ![扩展控制弹窗](assets/screenshots/popup-webgpu.png) | ![网页内悬浮字幕](assets/screenshots/overlay-demo.png) |

## 核心特性

1. **纯浏览器捕获标签页音频（不静音透传）**
   - 在支持的 X 和 LinkedIn 播放器上可通过 `captureStream()` 读取所选视频音频。标签页采集模式通过 `chrome.tabCapture.getMediaStreamId` 获取音频流。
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
