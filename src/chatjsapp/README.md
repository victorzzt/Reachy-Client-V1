---
title: Reachy Chat JS
emoji: 💬
colorFrom: blue
colorTo: indigo
sdk: static
short_description: Local Vite text chat with Reachy Mini's robot picker.
tags:
  - reachy_mini
---

# Reachy Chat JS / Reachy JS 聊天应用

## 本地 Vite 启动 / Run locally with Vite

This edition runs as a local Vite web app. The Reachy Mini Host Shell provides Hugging Face sign-in and the online robot picker. You do not need to publish a Hugging Face Space to use the local page.

此版本通过本地 Vite 网页运行。Reachy Mini Host Shell 提供 Hugging Face 登录和在线机器人选择器；使用本地页面不需要发布 Hugging Face Space。

The Host Shell integration follows the [official Reachy Mini JS App Creation Guide](https://github.com/pollen-robotics/reachy_mini/blob/main/ts/APP_CREATION_GUIDE.md).

Host Shell 接入方式遵循[官方 Reachy Mini JS App Creation Guide](https://github.com/pollen-robotics/reachy_mini/blob/main/ts/APP_CREATION_GUIDE.md)。

Requirements: Node.js 20.19+ or 22.12+ and npm. Hugging Face credentials are needed only for the Host Shell cloud/physical-robot picker. A local simulator can be used without signing in if its Reachy daemon is running on this computer at `127.0.0.1:8000`.

需要 Node.js 20.19+ 或 22.12+ 和 npm。只有使用 Host Shell 云端/实体机器人选择器时才需要 Hugging Face 凭据。本地模拟器无需登录，但其 Reachy daemon 必须运行在当前电脑的 `127.0.0.1:8000`。

From the repository root, install the app dependencies and create the local Hugging Face development credentials file:

在仓库根目录安装 app 依赖，并创建本机 Hugging Face 开发凭据文件：

```sh
cd src/chatjsapp
npm install
cp .env.local.example .env.local
```

For the Host Shell cloud/physical-robot picker, edit `src/chatjsapp/.env.local` and set a Hugging Face personal access token with **read** access and your Hugging Face username. This token is optional when using only the local simulator. Keep `.env.local` private; it is ignored by Git.

如需 Host Shell 云端/实体机器人选择器，请编辑 `src/chatjsapp/.env.local`，填入具有 **read** 权限的 Hugging Face personal access token 和 Hugging Face 用户名。只使用本地模拟器时可以跳过。请勿公开 `.env.local`；Git 已忽略该文件。

The text chat connection also needs the backend account configured by the Python client. If `src/chat/.env` does not exist, create it from the example and fill in `USERNAME` and `PASSWORD`:

文本聊天还需要 Python 客户端使用的后端账号配置。如果 `src/chat/.env` 尚不存在，请从示例创建，并填写 `USERNAME` 和 `PASSWORD`：

```sh
if [ ! -f ../chat/.env ]; then cp ../chat/.env.example ../chat/.env; fi
```

Run the local web app:

启动本地网页 app：

```sh
npm run dev
```

Open **http://localhost:5173**. If a local simulator is running, it appears as a **Local Simulator** connection card; click **Connect** to use it. When daemon media is enabled, click **Enable simulator mic & speaker** to receive the simulator's microphone and send assistant audio to its speaker. Otherwise, sign in if prompted and select an online Reachy Mini through Host Shell. User messages and backend response events appear in the live log. Stop the Vite server with Ctrl+C.

打开 **http://localhost:5173**。如果检测到本机正在运行的模拟器，页面会显示 **Local Simulator** 连接卡片，点击 **Connect** 即可连接。daemon 媒体已启用时，点击 **Enable simulator mic & speaker**，网页即可接收模拟器麦克风并把助手语音发送到模拟器扬声器。否则按提示登录，并通过 Host Shell 选择在线 Reachy Mini。用户消息和后端回复事件会显示在实时日志中。按 Ctrl+C 停止 Vite 服务。

Start the simulator with media enabled (`reachy-mini-daemon --sim`), and make sure `gst-inspect-1.0 webrtcsink` and `gst-inspect-1.0 webrtcsrc` succeed. Do not pass `--no-media`; that option disables audio, camera, and WebRTC in the daemon. See [REACHY_MINI_SIMULATOR.md](../../docs/REACHY_MINI_SIMULATOR.md) for the GStreamer and Linux audio-device setup.

请使用启用媒体的方式启动模拟器（`reachy-mini-daemon --sim`），并确认 `gst-inspect-1.0 webrtcsink` 与 `gst-inspect-1.0 webrtcsrc` 均可正常运行。不要添加 `--no-media`；该参数会关闭 daemon 的音频、相机和 WebRTC。GStreamer 及 Linux 音频设备配置见 [REACHY_MINI_SIMULATOR.md](../../docs/REACHY_MINI_SIMULATOR.md)。

The local Host Shell connects to the robot through Hugging Face signaling and WebRTC. The Vite development server separately proxies backend login and the chat WebSocket, reading credentials from `src/chat/.env`; those backend credentials are not sent to the browser. Keep the Vite server running while using the chat UI.

本地 Host Shell 通过 Hugging Face signaling 和 WebRTC 连接机器人。Vite 开发服务器另行代理后端登录和聊天 WebSocket，并从 `src/chat/.env` 读取凭据；后端账号不会发送到浏览器。使用聊天界面期间请保持 Vite 服务运行。

## Current scope / 当前实现范围

For a physical robot, click **Enable robot mic & voice**. For the local simulator, click **Enable simulator mic & speaker**. The browser receives Reachy's audio over WebRTC and loads the Python app's three ONNX files into a local ONNX Runtime Web worker. While the app is in standby, microphone audio is used only for local wake-word detection and is not sent to the chat backend. Say **“Reachy”** to wake the robot and start a voice conversation. The simulator's audio is supplied by the host GStreamer media server; USB robot permissions are not needed.

连接实体机器人后，点击 **Enable robot mic & voice**；连接本地模拟器后，点击 **Enable simulator mic & speaker**。网页通过 WebRTC 接收 Reachy 音频，并在本地 ONNX Runtime Web worker 中加载 Python app 使用的三个 ONNX 模型。待机时麦克风音频只用于本地唤醒词识别，不会发送到聊天后端。说 **“Reachy”** 可唤醒机器人并开始语音对话。模拟器音频由主机上的 GStreamer 媒体服务提供，无需实体机器人 USB 权限。

When using the local simulator, its microphone and speaker are the audio devices selected by the host's GStreamer/PipeWire/PulseAudio session. Run the daemon as the logged-in desktop user and make sure the intended host input/output devices are active and unmuted. The browser does not need direct microphone permission: it receives the simulator's microphone over local WebRTC. This does not use the physical Reachy Mini microphone array.

使用本地模拟器时，模拟器的麦克风和扬声器是主机 GStreamer/PipeWire/PulseAudio 会话所选的音频设备。请以当前桌面登录用户运行 daemon，并确认主机输入/输出设备已启用且未静音。浏览器无需直接申请麦克风权限：模拟器麦克风通过本机 WebRTC 传入网页。此模式不会使用实体 Reachy Mini 的麦克风阵列。

The detector uses the same Reachy ONNX model, a 0.5 score threshold, and two consecutive hits as `src/chat/wakeword.py`. During connection and wake-up it buffers up to 100 1024-sample frames (about 6.4 seconds) to preserve the phrase after the wake word. A 300-second period without detected speech returns the robot to sleep. In an active conversation, a sleep request must include the wake word, for example **“Reachy, go to sleep”** or **“瑞奇，休息一下”**. Typing any message while in standby also wakes the robot and starts a conversation.

识别逻辑与 `src/chat/wakeword.py` 一致：复用 Reachy ONNX 模型、0.5 分数阈值和连续两次命中。连接及唤醒期间最多缓存 100 个 1024 采样音频块（约 6.4 秒），以保留唤醒词之后的语音。连续 300 秒未检测到语音后，机器人会返回休眠状态。活动对话中的休眠指令必须包含唤醒词，例如 **“Reachy, go to sleep”** 或 **“瑞奇，休息一下”**。待机时输入任何文本也会唤醒机器人并开始对话。

The app reads `WAKEWORD_THRESHOLD`, `WAKEWORD_REQUIRED_HITS`, `SPEECH_RMS_THRESHOLD`, and `CONVERSATION_TIMEOUT_SECONDS` from `src/chat/.env`, using the same defaults as the Python chat app when an entry is absent.

如果 `src/chat/.env` 中配置了 `WAKEWORD_THRESHOLD`、`WAKEWORD_REQUIRED_HITS`、`SPEECH_RMS_THRESHOLD` 或 `CONVERSATION_TIMEOUT_SECONDS`，app 会读取这些值；未配置时使用与 Python chat app 相同的默认值。

Wake-word recognition runs on the browser's WebAssembly CPU provider and does not require a Python sidecar. The first audio enable downloads the bundled model and runtime assets from the local Vite server; after that, inference runs locally in the browser worker.

唤醒词识别通过浏览器 WebAssembly CPU provider 运行，不需要额外启动 Python sidecar。首次启用音频时，浏览器会从本地 Vite 服务加载打包的模型和运行时文件；之后推理在浏览器 worker 中本地运行。

Local simulator discovery/control, its GStreamer WebRTC signaling proxy, and the backend WebSocket proxy are Vite development-server features in `vite.config.mjs`. A static Hugging Face deployment would need separate proxy services and does not include local simulator discovery; publishing these static files alone does not provide those services.

本地模拟器探测/控制、GStreamer WebRTC 信令代理和后端 WebSocket 代理都由 `vite.config.mjs` 中的 Vite 开发服务器提供。静态 Hugging Face 部署需要单独提供这些代理服务，也不包含本地模拟器探测；仅发布静态文件不会提供这些服务。

## Build / 构建

To create static frontend assets:

构建静态前端文件：

```sh
npm run build
```

The generated files are written to `dist/`. The backend proxy is a Vite development-server plugin and is not included in the static build.

生成文件位于 `dist/`。后端代理是 Vite 开发服务器插件，不会打包到静态构建产物中。
