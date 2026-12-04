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

Requirements: Node.js 20.19+ or 22.12+, npm, and a Hugging Face account that can see the online robot. The robot must be online and registered to that same account.

需要 Node.js 20.19+ 或 22.12+、npm，以及能够查看该在线机器人的 Hugging Face 账号。机器人需要在线，并注册到同一个账号。

From the repository root, install the app dependencies and create the local Hugging Face development credentials file:

在仓库根目录安装 app 依赖，并创建本机 Hugging Face 开发凭据文件：

```sh
cd src/chatjsapp
npm install
cp .env.local.example .env.local
```

Edit `src/chatjsapp/.env.local` and set a Hugging Face personal access token with **read** access and your Hugging Face username. This token is used only by the local Host Shell. Keep `.env.local` private; it is ignored by Git.

编辑 `src/chatjsapp/.env.local`，填入具有 **read** 权限的 Hugging Face personal access token 和 Hugging Face 用户名。此 token 只供本机 Host Shell 使用。请勿公开 `.env.local`；Git 已忽略该文件。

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

Open **http://localhost:5173**, sign in if prompted, and select an online Reachy Mini. Once connected, use the text box; user messages and backend response events appear in the live log. Stop the Vite server with Ctrl+C.

打开 **http://localhost:5173**，按提示登录，然后选择一台在线的 Reachy Mini。连接成功后即可使用文本框；用户消息和后端回复事件会显示在实时日志中。按 Ctrl+C 停止 Vite 服务。

The local Host Shell connects to the robot through Hugging Face signaling and WebRTC. The Vite development server separately proxies backend login and the chat WebSocket, reading credentials from `src/chat/.env`; those backend credentials are not sent to the browser. Keep the Vite server running while using the chat UI.

本地 Host Shell 通过 Hugging Face signaling 和 WebRTC 连接机器人。Vite 开发服务器另行代理后端登录和聊天 WebSocket，并从 `src/chat/.env` 读取凭据；后端账号不会发送到浏览器。使用聊天界面期间请保持 Vite 服务运行。

## Current scope / 当前实现范围

After selecting a robot, click **Enable robot mic & voice**. The browser then streams Reachy's microphone audio to the backend and plays backend speech through the robot speaker. The click is required to activate the browser audio pipeline. The app uses the robot's WebRTC microphone track; it does not ask for the laptop microphone.

选择机器人后，点击 **Enable robot mic & voice**。网页会把 Reachy 麦克风音频流发送到后端，并通过机器人扬声器播放后端语音。浏览器音频管线需要这次点击来启动。app 使用机器人的 WebRTC 麦克风轨道，不会请求笔记本电脑麦克风。

The JS version still does not port the Python app's local wake-word detection or robot motion reactions. Use the [Python app guide](../chatapp/README.md) for those features.

JS 版尚未移植 Python app 的本地唤醒词识别和机器人动作反馈。如需这些功能，请使用 [Python app 说明](../chatapp/README.md)。

The backend WebSocket proxy lives in `vite.config.mjs` and is intended for local Vite development. A static Hugging Face deployment would need a separate backend proxy service; publishing these static files alone does not provide that proxy.

后端 WebSocket 代理位于 `vite.config.mjs`，供本地 Vite 开发使用。若要部署为静态 Hugging Face Space，还需要单独提供后端代理服务；仅发布静态文件不会提供该代理。

## Build / 构建

To create static frontend assets:

构建静态前端文件：

```sh
npm run build
```

The generated files are written to `dist/`. The backend proxy is a Vite development-server plugin and is not included in the static build.

生成文件位于 `dist/`。后端代理是 Vite 开发服务器插件，不会打包到静态构建产物中。
