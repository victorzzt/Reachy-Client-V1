# Reachy Mini Web App 部署指南 / Reachy Mini Web App Deployment Guide

本文说明如何开发、部署和启动 Reachy Mini Web App，并区分浏览器端 JS Space 与运行在机器人上的 Python App。当前仓库的 `src/chatapp/` 属于 Python App：它复用 `src/chat/` 的麦克风、后端 WebSocket 和日志，因此采用机器人本地部署流程。

This guide covers development, deployment, and launch for Reachy Mini web apps. It distinguishes browser based JS Spaces from Python apps running on the robot. This repository's `src/chatapp/` is a Python app: it reuses the microphone, backend WebSocket, and logs in `src/chat/`, so it follows the on-robot deployment path.

## 选择应用类型 / Choose an app type

| 类型 / Type | 适用场景 / Best for | 机器人连接 / Robot connection |
| --- | --- | --- |
| JS Web App / JS Web App | 静态网页、远程控制、摄像头或音视频界面；无需在机器人上运行 Python 循环。 / Static pages, remote control, camera or audio/video UI; no Python control loop on the robot. | 浏览器通过 Reachy Mini JS SDK 登录并从可用机器人列表中选择；仅有一台空闲机器人时可自动选择。 / The browser authenticates through the Reachy Mini JS SDK and selects an available robot; it can auto-select when exactly one is free. |
| Python App + Web UI / Python App + Web UI | 需要复用机器人本地 Python 代码、连续控制循环、现有语音或本地模型。 / Reusing on-robot Python code, continuous control loops, existing speech, or local models. | Reachy Mini Control 启动应用，并把已连接的 `ReachyMini` 实例交给应用。 / Reachy Mini Control starts the app and supplies its connected `ReachyMini` instance. |

如果目标是从普通浏览器连接 HF 账户下在线的机器人，优先使用 JS SDK。它通过 Hugging Face 登录和中央 signaling 服务获取机器人列表，不会扫描任意内网 IP。若应用必须直接使用 `src/chat/` 的 Python 音频循环，则使用 Python App；机器人由 Reachy Mini Control 发现和连接，网页只连接到该应用的页面。

For a regular browser app that connects to robots registered to a Hugging Face account, prefer the JS SDK. It gets the robot list through Hugging Face authentication and the central signaling service; it does not scan arbitrary LAN addresses. If an app must use the Python audio loop in `src/chat/`, use a Python App. Reachy Mini Control discovers and connects to the robot, and the browser opens that app's page.

## JS Web App：发布到 Hugging Face Space / JS Web App: publish to a Hugging Face Space

Reachy Mini 的 JS SDK 在浏览器中经 WebRTC 与机器人通信。应用通常是托管在 Hugging Face Space 的静态 HTML/JavaScript 页面；SDK 负责 OAuth、机器人列表、signaling 和 WebRTC 建连。新项目可从 [官方 JS App 创建指南](https://github.com/pollen-robotics/reachy_mini/blob/main/ts/APP_CREATION_GUIDE.md)开始，并查看 [JavaScript SDK 文档](https://huggingface.co/docs/reachy_mini/SDK/javascript-sdk)。

The Reachy Mini JS SDK communicates with the robot over WebRTC from the browser. An app is usually a static HTML/JavaScript page hosted on a Hugging Face Space; the SDK handles OAuth, robot discovery, signaling, and WebRTC setup. Start with the [official JS app creation guide](https://github.com/pollen-robotics/reachy_mini/blob/main/ts/APP_CREATION_GUIDE.md) and the [JavaScript SDK reference](https://huggingface.co/docs/reachy_mini/SDK/javascript-sdk).

一般流程是创建一个 Static Space，在页面中安装或导入 `@pollen-robotics/reachy-mini-sdk`，然后用 `autoConnect()` 建立会话。若账户下有多台可用机器人，应用应提供选择界面；若仅有一台，SDK 可以自动选择。机器人必须已登录对应的 Hugging Face 账户并在线。

The usual workflow is to create a Static Space, install or import `@pollen-robotics/reachy-mini-sdk`, then call `autoConnect()` to establish a session. If several robots are available to the account, provide a picker; if only one is available, the SDK can select it automatically. The robot must be online and signed in to the matching Hugging Face account.

将网页、SDK 依赖、Space 的 README 和图标提交到 Space 仓库并推送。打开 Space 确认页面正常运行，再从 Reachy Mini Control 的 **Applications / Discover Apps** 中安装或打开应用。不要把 Hugging Face access token、API key 或机器人密码写入前端 JavaScript；浏览器端的用户认证由 SDK 处理，服务端密钥放在 Space Secrets 中。

Commit the page, SDK dependencies, Space README, and icon to the Space repository and push them. Confirm the Space runs, then install or open it from **Applications / Discover Apps** in Reachy Mini Control. Never put a Hugging Face access token, API key, or robot password in browser JavaScript. The SDK handles browser user authentication; server side secrets belong in Space Secrets.

## Python App：机器人本地运行并提供网页 / Python App: run on the robot and serve a page

Python App 由 Reachy Mini daemon 管理生命周期：Control 启动已安装的应用，把连接好的 `ReachyMini` 与停止事件传给 `run()`；停止时发送 SIGINT。一个机器人同一时间只能运行一个托管 App。若应用包含网页，在 `ReachyMiniApp` 子类中设置 `custom_app_url = "http://0.0.0.0:<port>"`，并在 `self.settings_app` 注册 API 路由；静态页面放在包内的 `static/` 目录。Control 会打开该网页，同一内网的浏览器也可以访问 `http://<机器人地址>:<port>`。

The Reachy Mini daemon manages a Python app's lifecycle: Control starts an installed app and passes its connected `ReachyMini` instance and stop event to `run()`; stopping the app sends SIGINT. Only one managed app can run on a robot at a time. To serve a web page, set `custom_app_url = "http://0.0.0.0:<port>"` on a `ReachyMiniApp` subclass and register API routes on `self.settings_app`; put static files in the package's `static/` directory. Control opens the page, and browsers on the same LAN can also visit `http://<robot-address>:<port>`.

官方文档建议用 `reachy-mini-app-assistant` 生成包结构、metadata 和 entry point。开发机需安装兼容的 Reachy Mini SDK 与 Python 3.12：

The official guide recommends `reachy-mini-app-assistant` to generate the package structure, metadata, and entry point. Use Python 3.12 and a compatible Reachy Mini SDK on the development machine:

```sh
uv pip install reachy-mini
reachy-mini-app-assistant create my_reachy_app /path/to/my_reachy_app
cd /path/to/my_reachy_app
reachy-mini-app-assistant check .
```

本地开发完成后，可通过 `reachy-mini-app-assistant publish` 发布为 Hugging Face Space，也可先复制到机器人本地安装。Python App 的 Space 首页可以用 `sdk: static` 托管说明页；App 列表通过 Space README 的 `reachy_mini_python_app` tag 识别 Python 包，机器人本地的运行逻辑仍由 app entry point 启动。详见 [Building & Publishing Apps](https://huggingface.co/docs/reachy_mini/SDK/apps)。

When local development is ready, publish it as a Hugging Face Space with `reachy-mini-app-assistant publish`, or copy it to the robot for a local install. The Space landing page for a Python app can use `sdk: static`; the app list discovers the Python package from the `reachy_mini_python_app` tag in the Space README, and the robot runs its logic through the app entry point. See [Building & Publishing Apps](https://huggingface.co/docs/reachy_mini/SDK/apps).

## 本机 Web + 虚拟 Reachy Mini / Local web app + Reachy Mini simulator

可以直接在开发机运行同一个 Python App：模拟器、聊天程序和网页都在本机，浏览器打开 `http://127.0.0.1:8042`。不需要 Node.js、Hugging Face 登录或发布 Space；Reachy Mini SDK 的 `wrapped_run()` 负责连接当前主机上的 daemon 并启动 App 网页服务。官方也支持在 daemon 已运行时直接运行 `python -m my_app.main` 进行本地迭代。

You can run the same Python app on your development computer: the simulator, chat process, and web page all run locally, and the browser opens `http://127.0.0.1:8042`. No Node.js, Hugging Face login, or Space publishing is needed. Reachy Mini SDK's `wrapped_run()` connects to the daemon on the current host and starts the app web server. The official guide also supports running `python -m my_app.main` directly for local iteration while the daemon is running.

先创建并启用 Python 3.12 环境，安装模拟器、聊天依赖和本地 App 包。下面以 Conda 环境为例；项目已有的 `.env` 不会被覆盖：

Create and activate a Python 3.12 environment, then install the simulator, chat dependencies, and local app package. This example uses Conda and preserves an existing `.env`:

```sh
conda create -n reachy_mini_env python=3.12 pip -y
conda activate reachy_mini_env
python -m pip install "reachy-mini[mujoco]"
python -m pip install -r src/chat/requirements.txt
python -m pip install --no-deps openwakeword==0.6.0
python -m pip install -e src/chatapp
if [ ! -f src/chat/.env ]; then cp src/chat/.env.example src/chat/.env; fi
```

编辑 `src/chat/.env`，填入聊天后端账号。然后在终端 A 启动本地模拟器，并保持运行：

Edit `src/chat/.env` with the chat backend credentials. Then start the simulator in Terminal A and leave it running:

```sh
conda activate reachy_mini_env
reachy-mini-daemon --sim
```

在终端 B 启用同一环境并从 `src/chatapp/` 启动 App。`ReachyMiniApp.wrapped_run()` 会连接本机 daemon；App 自己提供网页，因此不需要另开 Vite、Node 或 `http.server`：

In Terminal B, activate the same environment and start the app from `src/chatapp/`. `ReachyMiniApp.wrapped_run()` connects to the local daemon. The app serves its own page, so you do not need Vite, Node, or `http.server`:

```sh
conda activate reachy_mini_env
cd src/chatapp
python -m chatapp.main
```

打开 `http://127.0.0.1:8042`。关闭时在 App 终端按 Ctrl+C；模拟器则在终端 A 按 Ctrl+C。这个本机流程假设模拟器 daemon 和 App 在同一台电脑上；若模拟器在另一台主机，请按 [模拟器 SSH 隧道说明](LinuxSim.md)连接，并配置对应的 SDK host 与本机媒体 backend。

Open `http://127.0.0.1:8042`. Press Ctrl+C in the app terminal to stop the app, and Ctrl+C in Terminal A to stop the simulator. This local workflow assumes the simulator daemon and app run on the same computer. If the simulator is on a different host, follow the [simulator SSH tunnel guide](LinuxSim.md) and configure the SDK host and local media backend accordingly.

## 本仓库 Reachy Chat 的本地部署 / Local deployment for this repository's Reachy Chat

下面的步骤将应用部署到无线版 Reachy。先确认机器人和开发机处于同一内网，并将 `<机器人IP>` 替换为实际地址。通过 SSH 输入设备凭据；不要把密码写进命令、文档或 Git。

These steps deploy the app to a Reachy Mini Wireless robot. Make sure the robot and development computer are on the same LAN, then replace `<ROBOT_IP>` with its address. Enter device credentials at the SSH prompt; do not put the password in commands, documentation, or Git.

从仓库根目录将 app 包复制到 `/home/pollen/apps/chatapp`，并把网页输入和日志桥接所需的聊天模块同步到现有 `/home/pollen/apps/chat/` 副本：

From the repository root, copy the app package to `/home/pollen/apps/chatapp` and sync the chat modules used by the web input and log bridge to the existing `/home/pollen/apps/chat/` copy:

```sh
scp -r src/chatapp pollen@<ROBOT_IP>:/home/pollen/apps/
scp src/chat/interaction.py src/chat/backend.py pollen@<ROBOT_IP>:/home/pollen/apps/chat/
```

首次部署时，先在 `/home/pollen/apps/chat/` 按 `src/chat/.env.example` 建立 `.env`，并配置后端账号；不要复制 `.env.example` 中的占位密码作为真实配置。当前聊天模型和依赖说明见 [src/chat/README.md](../src/chat/README.md)。在机器人上安装 app 包到 Reachy 的共享 Python 环境：

For a first deployment, create `/home/pollen/apps/chat/.env` from `src/chat/.env.example` and configure the backend account; placeholder values in `.env.example` are not real credentials. See [src/chat/README.md](../src/chat/README.md) for chat models and dependencies. Install the app package into Reachy's shared Python environment:

```sh
ssh pollen@<ROBOT_IP>
/venvs/apps_venv/bin/pip install -e /home/pollen/apps/chatapp
```

该聊天引擎使用本地 ONNX 唤醒词模型。若环境尚未安装聊天依赖，可在机器人上执行以下命令。Reachy OS 的 Python 3.12 ARM64 应对 `openwakeword` 使用 `--no-deps`，以跳过未使用且没有匹配 wheel 的 TFLite 依赖：

The chat engine uses a local ONNX wake-word model. If the chat dependencies are missing, install them on the robot as shown below. On Reachy OS's Python 3.12 ARM64, install `openwakeword` with `--no-deps` to skip its unused TFLite dependency, which has no matching wheel:

```sh
/venvs/apps_venv/bin/pip install -r /home/pollen/apps/chat/requirements.txt
/venvs/apps_venv/bin/pip install --no-deps openwakeword==0.6.0
```

启动 `reachy_chatapp` 前，先停止机器人上单独运行的 `src/chat/main.py` 进程，避免两个客户端争用麦克风、扬声器和后端会话。然后从 Reachy Mini Control 的 **Applications** 页面启动 app。Control 会把当前选中的 Reachy 连接交给应用，页面会显示连接状态；也可从同一内网打开 `http://<ROBOT_IP>:8042`。键入的文本会通过现有聊天 WebSocket 发送，机器人回复和 Python 客户端终端日志会同步出现在页面中。该应用绑定 `0.0.0.0:8042`，仅在可信内网使用。

Before starting `reachy_chatapp`, stop any standalone `src/chat/main.py` process on the robot so two clients do not compete for its microphone, speaker, or backend session. Then start the app from **Applications** in Reachy Mini Control. Control passes the selected Reachy connection to the app, and the page shows its connection state; alternatively, open `http://<ROBOT_IP>:8042` from the same LAN. Typed text uses the existing chat WebSocket, and robot replies plus Python client console output appear on the page. The app binds to `0.0.0.0:8042`, so use it only on a trusted LAN.

也可以通过 daemon REST API 安装 Hugging Face Space 并启动应用。安装会返回 `job_id`，等待 job 完成后再启动；应用名须与已安装 entry point 对应：

You can also install a Hugging Face Space and start it through the daemon REST API. Installation returns a `job_id`; wait for the job to finish before starting the app. The app name must match its installed entry point:

```sh
ROBOT=http://<ROBOT_IP>:8000
curl -X POST "$ROBOT/api/apps/install" \
  -H 'Content-Type: application/json' \
  -d '{"name":"<APP_NAME>","source_kind":"hf_space","url":"https://huggingface.co/spaces/<OWNER>/<SPACE>"}'

curl "$ROBOT/api/apps/job-status/<JOB_ID>"
curl -X POST "$ROBOT/api/apps/start-app/<APP_NAME>"
curl "$ROBOT/api/apps/current-app-status"
```

停止当前 App 使用 `POST /api/apps/stop-current-app`。启动另一个 App 前，先确认当前 app 已停止，避免多个程序同时使用机器人麦克风、扬声器或动作控制。

Stop the current app with `POST /api/apps/stop-current-app`. Before starting another app, confirm the current one has stopped so two programs do not compete for the robot's microphone, speaker, or motion control.

## 常见问题 / Troubleshooting

- **网页打开但 API 暂时返回 404 或 503：** Python App 的路由在 `run()` 开始后注册；等初始化完成后刷新页面。/ **The page opens, but an API temporarily returns 404 or 503:** Python app routes are registered when `run()` starts; refresh after initialization.
- **Control 看不到本地 app：** 确认已在 `/venvs/apps_venv` 中安装该包，且 `pyproject.toml` 声明了 `[project.entry-points."reachy_mini_apps"]`。/ **Control does not list a local app:** Confirm the package is installed in `/venvs/apps_venv` and `pyproject.toml` declares `[project.entry-points."reachy_mini_apps"]`.
- **App 已启动但网页无法连接：** 确认 `custom_app_url` 监听 `0.0.0.0`、端口可从内网访问，并打开机器人 IP 而不是 `0.0.0.0`。/ **The app runs, but the page cannot connect:** Confirm `custom_app_url` binds to `0.0.0.0`, the port is reachable on the LAN, and the browser uses the robot IP rather than `0.0.0.0`.
- **JS Space 看不到机器人：** 确认机器人在线、登录了与浏览器相同的 Hugging Face 账户，并且没有其他 WebRTC app 占用机器人。/ **A JS Space cannot see a robot:** Confirm the robot is online, signed in to the same Hugging Face account as the browser, and not occupied by another WebRTC app.

## 官方参考 / Official references

- [Reachy Mini Apps & Ecosystem](https://huggingface.co/docs/reachy_mini/index#-apps--ecosystem)
- [JavaScript SDK & Web Apps](https://huggingface.co/docs/reachy_mini/SDK/javascript-sdk)
- [Building & Publishing Apps](https://huggingface.co/docs/reachy_mini/SDK/apps)
- [Pollen Robotics Telepresence Space](https://huggingface.co/spaces/pollen-robotics/telepresence)
- [Pollen Robotics Emotions Space](https://huggingface.co/spaces/pollen-robotics/emotions)
