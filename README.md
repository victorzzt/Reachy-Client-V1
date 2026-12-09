# Reachy Client V1

本项目旨在为 Reachy 机器人构建客户端。计划对接 `v2_benchmarking` 的 `adnan_activity_refactor` 分支，并移植 QT Robot 客户端 `new_ws_connection` 分支中的交互流程。

This project aims to build a client for the Reachy robot. The client will connect to the `adnan_activity_refactor` branch of `v2_benchmarking` and port the interaction flow from the QT Robot client's `new_ws_connection` branch.

参考仓库链接见 [Reference.md](Reference.md)。本地参考副本放在 `Reference/` 下。

See [Reference.md](Reference.md) for repository links. Local reference copies are kept in `Reference/`.

WebSocket 协议有变更时，需从 `v2_benchmarking` 的 `adnan_activity_refactor` 分支同步更新本仓库的 `docs/CLIENT_PROTOCOL.md`。 [上游协议文档](https://github.com/amurphy99/v2_benchmarking/blob/adnan_activity_refactor/backend/chat_app/websocket/consumers/CLIENT_PROTOCOL.md)

When the WebSocket protocol changes upstream, sync this repository's `docs/CLIENT_PROTOCOL.md` from the `adnan_activity_refactor` branch of `v2_benchmarking`. [Upstream protocol document](https://github.com/amurphy99/v2_benchmarking/blob/adnan_activity_refactor/backend/chat_app/websocket/consumers/CLIENT_PROTOCOL.md)

Reachy Mini 模拟器的 Windows 和 Linux 快速启动步骤见[模拟器说明](docs/REACHY_MINI_SIMULATOR.md)。

For quick-start steps for the Reachy Mini simulator on Windows and Linux, see the [simulator guide](docs/REACHY_MINI_SIMULATOR.md).

## QT 对话客户端初步移植 / Initial QT Conversation Client Port

`src/chat/` 包含从 QT Robot Dementia Speech System Client V3 初步移植的 Reachy Mini 对话客户端。待机时它在本机识别唤醒词 “Reachy”；唤醒后展开头部，持续把麦克风 PCM 音频发送到 WebSocket，并在同一连接接收和播放后端语音。每次助手回复都会随机播放一个动作，之后恢复展开姿势；连续 5 分钟没有检测到语音后结束会话、收起头部和天线并回到唤醒待机。对话中也可说“Reachy，休息一下”或 “Reachy, take a break”；如果转写把 Reachy 写成同音的 “Richie” 或 “Ritchie” 也能识别，由本机意图分类立即进入睡眠姿态。无需逐轮按回车或重复唤醒，也保留了对话期间的文字调试输入。客户端将入口、音频转换、唤醒词与意图识别、后端协议、交互状态和机器人动作拆分到独立的 Python 模块。设备上另有可直接运行的副本 `~/apps/chat/`，配置和启动步骤见[对话客户端说明](src/chat/README.md)。

`src/chat/` contains the initial Reachy Mini port of the QT Robot Dementia Speech System Client V3 conversation client. In standby, it detects the “Reachy” wake word locally; after wake-up, it extends the head, continuously sends microphone PCM audio over the WebSocket, and receives and plays backend speech on that same connection. Each assistant reply triggers a random action, followed by a return to the extended pose; after five minutes without detected speech, the client ends the session, tucks the head and antennas, and returns to wake-word standby. During a conversation, “Reachy, take a break” triggers local intent detection and immediately returns the robot to its sleep pose; the transcript aliases “Richie” and “Ritchie” are accepted too. There is no Enter or repeated wake word between turns, and typed text remains available for debugging. The entry point, audio conversion, wake-word and intent detection, backend protocol, interaction state, and robot motions are split into separate Python modules. A standalone copy is also kept at `~/apps/chat/` on the robot. See the [conversation client guide](src/chat/README.md) for configuration and startup steps.

`src/chatapp/` packages that same chat engine as a Reachy Mini app with an in-app browser chat box and a live mirror of its existing console log. Reachy Mini Control supplies the selected, LAN-connected robot to the app; the page is served on port `8042`. See the [Reachy Chat app guide](src/chatapp/README.md).

`src/chatjsapp/` is the Vite browser version. It uses the Reachy Mini Host Shell for Hugging Face sign-in and online robot selection, then supports typed chat plus optional Reachy microphone input and speaker playback. Click **Enable robot mic & voice** in the app to activate its browser audio pipeline. Start locally with `cd src/chatjsapp && npm install && npm run dev`; see the [Vite JS app guide](src/chatjsapp/README.md).

## Webapp 与 chat 后端连接 / Webapp-to-chat connections

本仓库有两种网页聊天入口，但它们连接聊天后端的方式不同。Python Reachy app 在进程内调用 `src/chat/` 的 Python 聊天引擎；Vite JS app 则由 Node.js/Vite 服务端代理到 Cognibot chat backend，不会启动 `src/chat/main.py`。两者都从 chat 目录下的 `.env` 读取后端配置：本机仓库路径为 `src/chat/.env`，部署到 Reachy 后 Python app 使用 `~/apps/chat/.env`；本地 Vite 服务读取仓库中的 `src/chat/.env`。

This repository has two browser chat interfaces, and they reach the chat backend differently. The Python Reachy app calls the Python engine in `src/chat/` in-process. The Vite JS app uses its Node.js/Vite server as a proxy to the Cognibot chat backend; it does not start `src/chat/main.py`. Both read backend settings from a `.env` file in the chat directory: `src/chat/.env` in the repository, or `~/apps/chat/.env` for the deployed Python app on Reachy. Local Vite development reads the repository's `src/chat/.env`.

```mermaid
flowchart LR
  subgraph py["Python Reachy app · 8042 / Python Webapp"]
    pyui["Browser / 浏览器"]
    pyapi["FastAPI routes / API"]
    pyengine["src/chat Python engine<br/>VoiceInteractionApp + BackendClient"]
    pyui -->|"POST /api/send · text"| pyapi
    pyapi -->|"submit_web_text()"| pyengine
    pyapi -->|"SSE /api/events · live log"| pyui
  end

  subgraph js["Vite JS app · 5173 / JS Webapp"]
    jsui["Browser / 浏览器"]
    vite["Node.js + Vite<br/>local proxy / 本地代理"]
    jsui -->|"WebSocket /chat-ws · text/audio"| vite
    vite -->|"llm_response · audio_chunk · status"| jsui
  end

  backend["Cognibot chat backend / 聊天后端"]
  pyengine <-->|"HTTPS JWT login + WebSocket"| backend
  vite <-->|"POST /api/token/ + WSS WS_PATH"| backend
```

Python app 的网页把文本发到本机 [`src/chatapp/chatapp/main.py`](src/chatapp/chatapp/main.py) 中 FastAPI 的 `/api/send`，由 `VoiceInteractionApp.submit_web_text()` 交给同一进程里的 Python 聊天引擎。应用把引擎的标准输出镜像到 `/api/events`，浏览器通过 SSE 实时显示聊天日志。Python 引擎中的 [`BackendClient`](src/chat/backend.py) 自己登录后端并建立聊天 WebSocket，不经过 Vite。

The Python app page posts text to `/api/send` on the local FastAPI server in [`src/chatapp/chatapp/main.py`](src/chatapp/chatapp/main.py); `VoiceInteractionApp.submit_web_text()` passes it to the Python chat engine in the same process. The app mirrors the engine's standard output to `/api/events`, which the browser follows over SSE to show the live log. The engine's [`BackendClient`](src/chat/backend.py) logs in and opens its chat WebSocket directly; it does not go through Vite.

Vite JS app 的浏览器只连接本机的 `/chat-ws`。[`src/chatjsapp/vite.config.mjs`](src/chatjsapp/vite.config.mjs) 在服务端读取 `src/chat/.env`，向 `BASE_HTTP_URL` 的 `/api/token/` 登录，再连接 `WS_PATH` 指定的 `ws/chat/` WebSocket，并附带 `SOURCE` 和 `CHAT_TYPE`。浏览器发送文本 `transcription` 和活动对话中的 PCM `audio_data`；Vite 将后端的文字、音频块和状态事件转回浏览器。用户名、密码和 JWT 都留在 Vite 服务端，不打包进网页。

The Vite JS app's browser connects only to the local `/chat-ws` endpoint. [`src/chatjsapp/vite.config.mjs`](src/chatjsapp/vite.config.mjs) reads `src/chat/.env` on the server, logs in at `/api/token/` on `BASE_HTTP_URL`, then opens the WebSocket at `WS_PATH` (default `ws/chat/`) with `SOURCE` and `CHAT_TYPE`. The browser sends text as `transcription` and PCM `audio_data` during an active voice conversation; Vite relays backend text, audio chunks, and status events back to the browser. The username, password, and JWT stay on the Vite server and are not bundled into the page.

机器人连接与聊天后端连接是分开的：Vite JS app 的实体机器人选择由 Host Shell/Hugging Face 提供；本地 Simulator 则通过 Vite 的 `/api/local-simulator` 和 `/webrtc` 代理连接本机 Reachy daemon。`src/chatjsapp/.env.local` 中的 Hugging Face token（如使用）用于机器人选择，`src/chat/.env` 中的用户名和密码用于聊天后端登录，两者用途不同。静态 Hugging Face Space 构建不包含 Vite 服务端代理；部署静态页面时，还需在安全的服务端提供聊天代理，本地 Simulator 代理也不会随静态文件部署。

Robot access and chat-backend access are separate connections. The Vite JS app uses Host Shell/Hugging Face to select a physical robot; a local Simulator is reached through Vite's `/api/local-simulator` and `/webrtc` proxies to the local Reachy daemon. A Hugging Face token in `src/chatjsapp/.env.local` (if used) is for robot selection, while the username and password in `src/chat/.env` are for chat-backend login. A static Hugging Face Space build does not include the Vite server-side proxy; hosting the static page also requires a secure server-side chat proxy, and the local Simulator proxy is not part of the static files.

For deployment patterns covering browser based JS Spaces and on-robot Python apps, see the bilingual [Reachy Mini Web App deployment guide](docs/reachy-mini-deploy.md).

WebSocket 对话协议的权威副本仍是 `docs/CLIENT_PROTOCOL.md`；协议有变化时，需要从 `v2_benchmarking` 的 `adnan_activity_refactor` 分支同步。QT 客户端上游交互参考为 `Reference/QT-Robot-Dementia-Speech-System-Client-V3` 的 `new_ws_connection` 分支。

The authoritative copy of the conversation WebSocket protocol remains `docs/CLIENT_PROTOCOL.md`; sync it from the `adnan_activity_refactor` branch of `v2_benchmarking` when the protocol changes. The QT interaction reference is the `new_ws_connection` branch in `Reference/QT-Robot-Dementia-Speech-System-Client-V3`.

## Reachy Mini 目录安排 / Reachy Mini Directory Layout

Reachy Mini 上的代码、演示程序和测试统一放在 `~/apps/`。本项目副本位于 `~/apps/Reachy-Client-V1/`，上游 `reachy-mini-demo` 工作副本位于 `~/apps/reachy-mini-demo/`，测试脚本位于 `~/apps/Reachy-Client-V1/tests/`，运行日志和测试结果位于 `~/apps/logs/`。机器人 SDK 脚本须通过 `/venvs/apps_venv/bin/python` 运行。

Keep the code, demo and tests on Reachy Mini under `~/apps/`. The project copy lives in `~/apps/Reachy-Client-V1/`, the working copy of the upstream `reachy-mini-demo` lives in `~/apps/reachy-mini-demo/`, test scripts live in `~/apps/Reachy-Client-V1/tests/`, and runtime logs and test results live in `~/apps/logs/`. Run robot SDK scripts with `/venvs/apps_venv/bin/python`.

```text
~/apps/
├── Reachy-Client-V1/
│   ├── docs/
│   ├── src/
│   │   ├── chat/
│   │   └── selftest/
│   └── tests/
├── chat/                      # Standalone conversation client copy
│   └── models/                # Local Reachy wake-word model
├── reachy-mini-demo/
├── selftest/
└── logs/
```

每次更新代码、文档或测试后，都将更新的文件复制到机器人上 `~/apps/` 中对应的位置，再使用 Reachy SDK 虚拟环境运行或测试。对话客户端的模型放在 `~/apps/chat/models/`。使用 `~/apps/Reachy-Client-V1/tests/robot_smoke_test.sh` 运行硬件冒烟测试。

After each code, documentation or test update, copy the updated files to their matching locations under `~/apps/` on the robot, then run or test them in the Reachy SDK virtual environment. The conversation client's model lives under `~/apps/chat/models/`. Run the hardware smoke test with `~/apps/Reachy-Client-V1/tests/robot_smoke_test.sh`.

## Reachy Mini 自检 / Reachy Mini Self-Test

本仓库的自检代码和 systemd 单元位于 `src/selftest/`，设备副本位于 `~/apps/selftest/`。每次自检开始时会先启用电机并展开头部，再检查 daemon API、相机、Piper 问候语、动作与表情以及 Wi-Fi 连接状态；共用的 `tts.py` 会在每个测试阶段结束后用英语播报“xxx test OK/failed”。问候语阶段先把扬声器音量设为 100，并依配置通过本地 Piper ONNX 声音播报问候语。之后小幅活动头部、身体和两根天线，播放 `cheerful1`、`loving1`、`laughing1` 及配套音效。动作结束后机器人保持唤醒，继续播报 Wi-Fi SSID、仅从无线网卡读取的 IPv4、IPv6 状态和 Wi-Fi 阶段结果；未连接时会提示通过 Reachy app 连接。全部 Wi-Fi 信息播完后机器人再回到休眠姿态并确认电机已禁用。systemd 单元每次开机后都会在 daemon API 就绪时运行，报告写入 `~/apps/logs/selftest-last.json`。声音模型和 runtime 的安装方式见[自检说明](src/selftest/README.md)，本地模型和运行文件已加入 Git 忽略规则。

The self-test code and systemd unit live in `src/selftest/`, with the device copy under `~/apps/selftest/`. At the start of each run, the self-test enables the motors and extends Reachy's head before checking the daemon API, camera, configured Piper greetings, motion and expressions, and Wi-Fi connectivity. Shared `tts.py` speaks an English “xxx test OK/failed” result after each test stage. The greeting stage sets the speaker volume to 100 and speaks each configured greeting with a local Piper ONNX voice. The motion stage then gently moves head yaw, pitch, and roll, body yaw, and both antennas. It plays the `cheerful1`, `loving1`, and `laughing1` expressions with their bundled sounds. Reachy stays awake through the Wi-Fi SSID, Wi-Fi-interface IPv4, IPv6, and stage-result announcements, then returns to its sleep pose and verifies that the motors are disabled. The systemd unit runs at each boot after the daemon API is ready. The report is written to `~/apps/logs/selftest-last.json`. See [the self-test guide](src/selftest/README.md) to install Piper and download the configured voices; local models and runtime binaries are ignored by Git.

## 记录 / Records

20261117 - 仓库提交测试

20261117 - repository commit test
