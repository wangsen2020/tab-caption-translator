# Privacy Policy — CapTrans

Last updated: 2026-12-17

CapTrans ("the Extension") is an open-source Chrome extension (`tab-caption-translator`) designed for real-time speech recognition and subtitle translation on web videos.

## 1. Audio Capture & Speech Recognition
- When you start captioning on a tab, CapTrans uses Chrome's `tabCapture` and `offscreen` APIs to process the active tab's audio locally inside your browser via WebGPU / WebAssembly (Moonshine / Whisper ONNX models via Transformers.js).
- **Audio streams are never recorded, persisted, or uploaded to any remote server.**
- On supported players with native captions (such as YouTube, Bilibili, or HTML5 `<track>`), CapTrans can read the visible caption text directly from the DOM without running speech recognition.

## 2. Model Weights Download
- The first time you use a local speech model, CapTrans downloads the selected model files directly from Hugging Face (`https://huggingface.co`, `https://*.hf.co`, `https://cas-bridge.xethub.hf.co`) and caches them locally in your browser's Cache Storage for offline reuse.

## 3. Subtitle Translation Requests
- Recognized or extracted caption text is sent only to the translation endpoint you choose in the extension settings:
  - Google Translate (`https://translate.googleapis.com`)
  - Microsoft Edge Translator (`https://edge.microsoft.com`, `https://api-edge.cognitive.microsofttranslator.com`)
  - Local Ollama (`http://127.0.0.1` / `http://localhost`) running on your own machine
- If you select "Original only" mode, no translation requests are sent.

## 4. Local Storage & Zero Tracking
- Extension preferences, floating subtitle coordinates/size, and a local LRU translation cache (`tct_translation_cache_v1`) are stored strictly in `chrome.storage.local` on your device.
- CapTrans operates **no developer backend server**, collects **no personal data**, runs **no analytics or advertising trackers**, and **never sells or shares user data with third parties**.

## 5. Contact & Source Code
- Source code and issue tracker: https://github.com/wangsen2020/tab-caption-translator
