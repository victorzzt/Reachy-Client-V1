---
title: Reachy Chat
emoji: 💬
colorFrom: blue
colorTo: indigo
sdk: static
short_description: Text chat with your Reachy Mini; see the live chat log.
tags:
  - reachy_mini
  - reachy_mini_python_app
---

# Reachy Chat / Reachy 聊天应用

Reachy Chat reuses the Python chat engine in `src/chat/` and adds a browser text box with a live view of the same conversation log.

Reachy Chat 复用 `src/chat/` 中的 Python 聊天引擎，并提供网页文本框，实时显示同一份对话日志。

For the Vite version with the Hugging Face robot picker, use [`../chatjsapp/README.md`](../chatjsapp/README.md). That edition starts with `npm run dev` at `http://localhost:5173`; the Python instructions below are for this on-robot Reachy Mini app.

如需带 Hugging Face 机器人选择器的 Vite 版本，请查看 [`../chatjsapp/README.md`](../chatjsapp/README.md)。该版本使用 `npm run dev`，网页地址为 `http://localhost:5173`；下方 Python 启动说明对应本地/机器人运行的 Python app。

## 本机运行虚拟 Reachy / Run locally with the simulator

You can run the simulator, chat app, and web page on the same computer. This path uses Python to serve the app page; it does not require Node.js or Hugging Face publishing.

可以在同一台电脑上运行模拟器、聊天 app 和网页。网页由 Python app 提供，不需要 Node.js，也不需要发布到 Hugging Face。

Use Python 3.12. From the repository root, install the simulator, chat dependencies, and app package. These commands preserve an existing backend `.env` file:

使用 Python 3.12。在仓库根目录安装模拟器、聊天依赖和 app 包。以下命令会保留已存在的后端 `.env` 文件：

```sh
conda create -n reachy_mini_env python=3.12 pip -y
conda activate reachy_mini_env
python -m pip install "reachy-mini[mujoco]"
python -m pip install -r src/chat/requirements.txt
python -m pip install --no-deps openwakeword==0.6.0
python -m pip install -e ./src/chatapp
if [ ! -f src/chat/.env ]; then cp src/chat/.env.example src/chat/.env; fi
```

Edit `src/chat/.env` and enter the chat backend account. Keep this file private; it is ignored by Git.

编辑 `src/chat/.env` 并填写聊天后端账号。请妥善保管该文件；它已被 Git 忽略。

In Terminal 1, start the simulator and leave it running:

在终端 1 启动模拟器，并保持运行：

```sh
conda activate reachy_mini_env
reachy-mini-daemon --sim
```

In Terminal 2, start the app from this directory:

在终端 2 从本目录启动 app：

```sh
conda activate reachy_mini_env
cd src/chatapp
python -m chatapp.main
```

Open **http://127.0.0.1:8042** in your browser. Press Ctrl+C in the app terminal to stop the app, then Ctrl+C in the simulator terminal to stop the virtual robot.

在浏览器打开 **http://127.0.0.1:8042**。要停止 app，请在 app 终端按 Ctrl+C；再在模拟器终端按 Ctrl+C 停止虚拟机器人。

These steps assume the simulator daemon and app run on the same computer. For a simulator on another host, see the [Linux simulator SSH tunnel guide](../../docs/LinuxSim.md); the SDK host and local media backend must match that setup.

以上步骤假设模拟器 daemon 和 app 在同一台电脑上。若模拟器运行在另一台主机，请参考 [Linux 模拟器 SSH 隧道说明](../../docs/LinuxSim.md)，并相应设置 SDK host 和本机媒体 backend。

## 部署到 Reachy Mini / Deploy to Reachy Mini

Install the app package in Reachy's shared SDK environment, then start `reachy_chatapp` from **Applications** in Reachy Mini Control:

将 app 包安装到 Reachy 的共享 SDK 环境，然后在 Reachy Mini Control 的 **Applications** 页面启动 `reachy_chatapp`：

```sh
/venvs/apps_venv/bin/pip install -e /home/pollen/apps/chatapp
```

The daemon supplies the selected robot connection to the app. Open its web view in Control, or visit `http://<Reachy-Mini-IP>:8042` from a browser on the same network.

Daemon 会把当前选中的机器人连接交给 app。可以在 Control 中打开网页，也可以在同一内网的浏览器访问 `http://<Reachy-Mini-IP>:8042`。

The shared environment also needs the chat dependencies and `openwakeword==0.6.0`. Follow the setup in the [chat guide](../chat/README.md); on Reachy OS, install openWakeWord with `--no-deps` to skip its unused TFLite dependency.

共享环境还需要聊天依赖和 `openwakeword==0.6.0`。请按[聊天客户端说明](../chat/README.md)安装；在 Reachy OS 上，openWakeWord 要使用 `--no-deps`，以跳过未使用的 TFLite 依赖。

Stop any separately running `src/chat/main.py` process before starting this app. Otherwise, both clients may compete for the microphone, speaker, and backend session.

启动此 app 前，先停止单独运行的 `src/chat/main.py` 进程，否则两个客户端可能争用麦克风、扬声器和后端会话。

## 工作方式 / How it works

The app keeps the existing local “Reachy” wake-word flow. Browser text starts a backend conversation when needed and follows the same `transcription` WebSocket path as terminal text. The app mirrors Python console output to the page as it is written.

App 保留原有的本地 “Reachy” 唤醒流程。需要时，网页文本会启动后端会话，并通过与终端文字相同的 `transcription` WebSocket 通路发送。Python 客户端日志会同步显示在网页中。

The Hugging Face Space metadata and root page provide an app listing and installation information. The live chat UI and chat engine run on the local computer or on Reachy, depending on which setup above you use.

Hugging Face Space 元数据和根页面用于应用展示与安装说明。实际聊天界面和引擎会根据上面的启动方式运行在本机或 Reachy 上。
