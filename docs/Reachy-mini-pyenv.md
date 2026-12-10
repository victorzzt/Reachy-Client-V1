# Reachy Mini Python 环境与安装清单 / Reachy Mini Python Environment and Setup Checklist

更新日期：2026-12-10。本文根据 Reachy Mini 官方文档、Reachy-Client-V1 仓库资料，以及对新设备 \<IP address> 的环境核验和官方系统诊断整理。官方当前安装指南列出 Python 3.10–3.12，并推荐 Python 3.12；上游 SDK 源码的元数据为 Python >=3.11。对本仓库的 Python 客户端，现阶段统一使用 Python 3.12。

Updated: 2026-12-10. This guide draws on the official Reachy Mini documentation, the Reachy-Client-V1 repository, an environment inspection, and the official system diagnostic on the new robot at \<IP address>. The current official installation guide lists Python 3.10–3.12 and recommends Python 3.12; the upstream SDK source metadata says Python >=3.11. Use Python 3.12 for this repository’s Python clients for now.

## 1. 先分清机器人和电脑上的环境 / Separate robot and computer environments

Reachy Mini Wireless 自带 Raspberry Pi、Reachy OS、后台 daemon 和 daemon 专用 Python 环境。组装后按官方手机 App 或 Reachy Mini Control 完成 Wi-Fi、账户绑定和系统更新；无线版 daemon 随机器人启动。运行电脑上的远程客户端时，只需在电脑安装 SDK 和客户端依赖，不需要在电脑另装一个机器人 daemon。

Reachy Mini Wireless includes a Raspberry Pi, Reachy OS, the background daemon, and a Python environment dedicated to the daemon. After assembly, use the official mobile app or Reachy Mini Control to configure Wi-Fi, link the account, and update the system. The wireless daemon starts with the robot. For a remote client on a computer, install the SDK and client dependencies on that computer; you do not need a second robot daemon there.

Reachy Mini Lite 通过 USB 连接电脑，daemon 运行在电脑上；模拟器也使用电脑上的 daemon。两者都要在电脑上安装 Python 环境、Reachy Mini SDK 和相应的系统依赖。模拟器另需 MuJoCo 扩展。

Reachy Mini Lite connects to a computer over USB, and its daemon runs on that computer. The simulator also runs its daemon on the computer. Both require a computer-side Python environment, the Reachy Mini SDK, and the relevant system dependencies. The simulator also needs the MuJoCo extra.

无线版的应用由 Reachy Mini 管理；官方文档把应用共用环境列为 /venvs/apps_venv。机器人 SDK 应用依赖安装到这个环境。/venvs/mini_daemon 则供 daemon 自己使用，不要把它当作应用环境，也不要往里面随意安装聊天客户端依赖。

Reachy Mini manages apps on the wireless robot; the official documentation identifies /venvs/apps_venv as the shared environment for apps. Install robot app dependencies there. /venvs/mini_daemon is for the daemon itself; do not treat it as the app environment or add chat-client dependencies to it.

## 2. 新装开发电脑时需要安装什么 / What to install on a new development computer

先安装 uv、Python 3.12、Git 和 Git LFS。Git LFS 用于仓库或应用引用的大文件模型；若只安装 PyPI SDK、且不下载任何模型，可不使用 Git LFS。

Install uv, Python 3.12, Git, and Git LFS. Git LFS is used for large model assets referenced by repositories or apps; it is not needed if you only install the PyPI SDK and download no models.

Linux 或 macOS 可用以下命令建立隔离环境。Windows PowerShell 的激活命令是 .\.venv-reachy\Scripts\Activate.ps1。每次打开新终端后，都要重新启用该环境再运行客户端。

On Linux or macOS, use the commands below to create an isolated environment. In Windows PowerShell, activate it with .\.venv-reachy\Scripts\Activate.ps1. Activate the environment again in every new terminal before running the client.

    curl -LsSf https://astral.sh/uv/install.sh | sh
    uv python install 3.12
    uv venv /venvs/apps_venv --python 3.12
    source /venvs/apps_venv/bin/activate
    python --version
    uv pip install "reachy-mini"

实体无线版远程连接和 Lite 本机控制只需安装 reachy-mini。要在电脑运行模拟器，则安装 reachy-mini[mujoco]。Linux 上如需相机、音频或 WebRTC 媒体功能，还要依官方 GStreamer 指南安装 GStreamer、PyGObject 和系统开发库；使用 Lite USB 时还要配置官方 udev USB 权限规则。按当前操作系统执行官方安装指南中的对应步骤。

For a remote connection to a physical wireless robot or local control of a Lite, install reachy-mini. To run the simulator on the computer, install reachy-mini[mujoco]. On Linux, camera, audio, or WebRTC media also requires GStreamer, PyGObject, and system development libraries from the official GStreamer guide. Lite USB access also needs the official udev USB permission rules. Follow the official installation guide for the relevant operating system.

Reachy Mini SDK 会随官方安装流程使用当前兼容的包版本。官方 2026 年 10 月安全更新还要求操作系统证书保持更新，并要求 pip >=26.2.2、certifi >=2026.10.19、uv >=0.13.4。新环境按官网安装步骤创建；已有环境按安全公告更新。无线机器人的系统镜像和 daemon 环境需要分别维护，更新本仓库依赖文件不会修复机器人镜像。

The official installation flow supplies compatible SDK packages. The October 2026 security update also requires current operating-system certificates, pip >=26.2.2, certifi >=2026.10.19, and uv >=0.13.4. Create new environments using the official installation steps and update existing environments according to the security notice. The wireless system image and daemon environment are maintained separately; updating this repository’s dependency files does not repair the robot image.

## 3. 安装本仓库的 Python 客户端 / Install this repository’s Python clients

运行语音聊天客户端或 Python Chat App 时，先在电脑的 Python 3.12 环境中安装 SDK、聊天依赖和 App 包。openwakeword 0.6.0 在 Reachy 的 ARM64 Python 上使用 ONNX 推理，因此仓库说明指定 --no-deps，避免安装未使用且没有匹配 wheel 的 TFLite 依赖。

To run the voice chat client or Python Chat App, first install the SDK, chat dependencies, and app package in the computer’s Python 3.12 environment. On Reachy’s ARM64 Python, openwakeword 0.6.0 uses ONNX inference. The repository guide specifies --no-deps to skip the unused TFLite dependency, which has no matching wheel.

    cd /path/to/Haru/ReachyMini/Reachy-Client-V1
    python -m pip install -r src/chat/requirements.txt
    python -m pip install --no-deps openwakeword==0.6.0
    python -m pip install -e src/chatapp

首次运行聊天客户端还需在 src/chat/.env 中填写聊天后端配置，并下载唤醒词及 ONNX 特征模型；模型文件有 SHA-256 校验。不要把 .env 或真实账号提交到仓库。聊天引擎和模型的细节见 src/chat/README.md。

The chat client also needs backend settings in src/chat/.env and its wake-word and ONNX feature models on first run; model files are checked with SHA-256. Do not commit .env or real credentials. See src/chat/README.md for the chat engine and model details.

部署到无线 Reachy 时，等 /venvs/apps_venv 存在后，再将这些依赖安装到该环境，并把 app 包安装到 Reachy Mini Control 可发现的 Python app entry point。示例部署命令见 docs/reachy-mini-deploy.md 和 src/chatapp/README.md。若 apps_venv 不存在，不要先执行这些 pip 命令。

When deploying to a wireless Reachy, wait until /venvs/apps_venv exists, then install these dependencies there and install the package with an entry point discoverable by Reachy Mini Control. See docs/reachy-mini-deploy.md and src/chatapp/README.md for deployment commands. If apps_venv is missing, do not run these pip commands yet.

若要部署仓库中的开机自检，还需要在机器人上安装 Piper 与 FFmpeg arm64 runtime，并下载 .env.example 指定的声音文件。使用 src/selftest/README.md 中的 set_local_env.sh 和 voice_model.sh 步骤；这些本地 runtime、声音和模型并非 Reachy SDK 的基础安装项。

If you deploy this repository’s boot self-test, also install the Piper and FFmpeg arm64 runtime on the robot and download the voices listed in .env.example. Follow the set_local_env.sh and voice_model.sh steps in src/selftest/README.md. These local runtimes, voices, and models are optional additions, not part of the base Reachy SDK install.

若使用浏览器版 Vite 客户端，则按 src/chatjsapp/README.md 安装 Node.js 包；它不使用上述 Python 聊天客户端环境。

For the browser-based Vite client, install the Node.js packages described in src/chatjsapp/README.md. It does not use the Python chat-client environment above.

## 4. Python 版本选择与升级 / Selecting and changing the Python version

截至 2026-12-10，官网没有把 Reachy Mini 推荐版本更新到 Python 3.13：官方安装指南仍写 3.10–3.12，并推荐 3.12。上游 SDK 当前源码最低要求为 >=3.11，但这不等于官方已将 3.13 列为支持版本。因此新建本机环境继续选择 Python 3.12。

As of 2026-12-10, the official recommendation has not moved to Python 3.13: the installation guide still lists 3.10–3.12 and recommends 3.12. The upstream SDK source currently has a >=3.11 minimum, but that does not mean Python 3.13 is officially listed as supported. Continue to choose Python 3.12 for new computer-side environments.

当官网将来明确加入新版本（例如 3.13）后，用官网列出的完整主次版本替换下方的 PYTHON_VERSION。新建一个环境并重装 SDK 和项目依赖；不要试图在旧 venv 中替换解释器。使用模拟器时，把 SDK 安装项改为 reachy-mini[mujoco]。

When the official guide explicitly adds a new version (for example, 3.13), replace PYTHON_VERSION below with the exact version listed there. Create a new environment and reinstall the SDK and project dependencies; do not try to replace the interpreter inside an existing venv. For simulation, change the SDK install target to reachy-mini[mujoco].

    PYTHON_VERSION=3.13
    uv python install "$PYTHON_VERSION"
    uv venv ".venv-reachy-$PYTHON_VERSION" --python "$PYTHON_VERSION"
    source ".venv-reachy-$PYTHON_VERSION/bin/activate"
    python --version
    uv pip install "reachy-mini"
    python -m pip install -r src/chat/requirements.txt
    python -m pip install --no-deps openwakeword==0.6.0
    python -m pip install -e src/chatapp

本仓库的 Python Chat App 当前在 src/chatapp/pyproject.toml 中限制 Python >=3.12,<3.13。官网支持新版本后，还要先核对 Reachy SDK、ONNX Runtime、PyGObject/GStreamer 和项目依赖是否已有对应 wheel，再更新 requires-python、此文档及相关启动说明；仅升级系统 Python 不会自动兼容这些依赖。

This repository’s Python Chat App currently constrains Python to >=3.12,<3.13 in src/chatapp/pyproject.toml. After the official guide adds a new version, first confirm that Reachy SDK, ONNX Runtime, PyGObject/GStreamer, and project dependencies provide compatible wheels. Then update requires-python, this guide, and the related startup instructions; upgrading system Python alone does not make those dependencies compatible.

无线 Reachy 的 Python 由 Reachy OS 管理。不要在机器人上自行替换 /venvs/mini_daemon 的 Python，也不要把电脑上的 uv 建环境步骤用于它。若要升级无线机器人的运行时，应通过官方系统更新或官方重刷流程，并保留 daemon 与 apps 环境之间的版本同步。

Reachy OS manages Python on the wireless robot. Do not replace the Python in /venvs/mini_daemon yourself, and do not use the computer-side uv environment commands on it. Upgrade a wireless robot runtime through the official system update or reflash process, preserving version synchronization between the daemon and app environments.

## 5. apps_venv 缺失时的排查 / Troubleshooting a missing apps_venv

source /venvs/apps_venv/bin/activate 报 No such file or directory 时，错误发生在 shell 读取激活脚本这一步。它表示目标文件或整个虚拟环境目录不存在；这不是某个库没有下载。库缺失通常会在运行 Python 导入时报告 ModuleNotFoundError。

If source /venvs/apps_venv/bin/activate reports No such file or directory, the error occurs while the shell is opening the activation script. It means the file or the entire virtual environment directory is absent; it does not indicate that one library failed to download. A missing library usually produces ModuleNotFoundError when Python tries to import it.

先通过 SSH 检查环境目录和 daemon 自己的解释器，不要改动系统 Python：

First inspect the environment directories and the daemon’s own interpreter over SSH. Do not change the system Python:

    ssh pollen@<ROBOT_IP>
    ls -al /venvs
    ls -ld /venvs/apps_venv /venvs/mini_daemon
    /venvs/mini_daemon/bin/python --version
    /venvs/mini_daemon/bin/python -m pip show reachy-mini

如果 apps_venv 不存在，先用 Reachy Mini 手机 App 或 Reachy Mini Control 检查并安装系统更新，然后重新确认目录。官方无线版指南建议执行 reachyminios_check 做系统完整性检查。官方桌面版“Reset apps environment”按钮适用于 Lite/模拟器环境；不要把它误当作无线机器人上的 SSH 重建命令。

If apps_venv is absent, check for and install system updates through the Reachy Mini mobile app or Reachy Mini Control, then check the directory again. The official wireless guide recommends reachyminios_check for a system integrity check. The desktop app’s “Reset apps environment” button is documented for Lite/simulation environments; do not treat it as an SSH recreation command for a wireless robot.

/venvs/apps_venv 是 Reachy OS 应用管理器使用的共享环境。当前官方文档没有给出一条可在无线机器人上手工重建它的 SSH 命令。若完成系统更新后仍缺失，应按官方无线系统修复/重刷流程处理或联系 Pollen 支持；不要把 /venvs/mini_daemon 复制成 apps_venv，也不要仅创建一个空 venv 后就安装 app，因为应用运行还依赖 daemon 管理的 entry point 和 SDK 版本同步。

/venvs/apps_venv is the shared environment used by Reachy OS’s app manager. Current official documentation does not provide an SSH command to recreate it manually on a wireless robot. If it remains missing after a system update, follow the official wireless system repair/reflash process or contact Pollen support. Do not copy /venvs/mini_daemon to apps_venv or create an empty venv and install an app there; app execution also depends on daemon-managed entry points and SDK version synchronization.

本次对 \<IP address> 的检查发现 /venvs 仅包含 mini_daemon，没有 apps_venv。机器人系统默认 python3 是 3.13.5；daemon 环境的 Python 是 3.12.13，已安装 reachy_mini 1.16.0，daemon 当时处于 active。用户回忆此前设备为 Python 3.12.12；本次没有重新连接旧设备核验。

This inspection of \<IP address> found only mini_daemon under /venvs and no apps_venv. The robot’s system python3 is 3.13.5; the daemon environment uses Python 3.12.13 and has reachy_mini 1.16.0 installed, with the daemon active at the time of inspection. The user recalls that the previous device used Python 3.12.12; that older device was not rechecked in this session.

## 6. 新机验证与本次检查记录 / New-robot verification and this inspection

新装无线设备完成 Wi-Fi 配置和系统更新后，可先查看 daemon 文档页 http://<ROBOT_IP>:8000/docs，再执行官方系统检查。项目内的只读 API 示例和 daemon 路由摘要见 docs/Reachy_Mini_SysCalls.md。不要把会驱动电机或播放动作的自检当成无副作用的环境检查。

After configuring Wi-Fi and updating a new wireless robot, first check the daemon docs at http://<ROBOT_IP>:8000/docs, then run the official system check. See docs/Reachy_Mini_SysCalls.md for read-only API examples and the daemon route summary. A self-test that moves motors or plays motions is not a side-effect-free environment check.

reachyminios_check 会测试音频播放/录音、相机，并检查串口电机和 IMU；它可能重启 daemon 并将音量设为 100。运行前应确保设备没有其他应用占用音频或串口，周围无人正在使用相机或麦克风，并留意音量变化。

reachyminios_check tests audio playback/recording and the camera, and checks the motor serial port and IMU. It may restart the daemon and set the speaker volume to 100. Before running it, make sure no other app is using the audio or serial port, that nobody is relying on the camera or microphone, and watch for volume changes.

本次在 \<IP address> 上运行该官方检查，daemon 最后报告成功重启；但整体镜像验证失败：webrtcsrc 与 webrtcsink 插件缺失，XL330 探测报告串口资源忙，系统找不到 i2cdetect 且未检出 IMU。检查还尝试通过 sudo 保存音量，但非交互 SSH 下提示需要终端/密码。随后再次 SSH 复核超时，因此检查后的当前音量与远程可达状态未确认。应先更新无线系统，再复跑检查并跟进这些系统项。

This official check was run on \<IP address>. The daemon reported a successful restart, but overall image validation failed: the webrtcsrc and webrtcsink plugins were missing, the XL330 probe reported the serial resource busy, i2cdetect was unavailable, and the IMU was not detected. The check also tried to save the volume through sudo but reported that it needed a terminal/password in non-interactive SSH. A follow-up SSH check timed out, so the current volume and remote reachability after the check were not confirmed. Update the wireless system first, then rerun the check and follow up on these system issues.

## 7. 仓库内 Reachy 资料索引 / Reachy references in this repository

本说明专注于 Python 环境。连接方式和部署见 README.md、docs/reachy-mini-deploy.md；模拟器见 docs/REACHY_MINI_SIMULATOR.md 与 docs/LinuxSim.md；聊天客户端见 src/chat/README.md；Python App 见 src/chatapp/README.md；自检和 Piper 见 src/selftest/README.md；daemon API 与 SDK 调用见 docs/Reachy_Mini_SysCalls.md；WebSocket 消息定义见 docs/CLIENT_PROTOCOL.md。

This guide focuses on Python environments. See README.md and docs/reachy-mini-deploy.md for connection and deployment; docs/REACHY_MINI_SIMULATOR.md and docs/LinuxSim.md for simulation; src/chat/README.md for the chat client; src/chatapp/README.md for the Python app; src/selftest/README.md for self-tests and Piper; docs/Reachy_Mini_SysCalls.md for daemon APIs and SDK calls; and docs/CLIENT_PROTOCOL.md for WebSocket messages.

官方参考：[SDK 安装指南](https://huggingface.co/docs/reachy_mini/en/SDK/installation)、[无线版快速开始](https://github.com/pollen-robotics/reachy_mini/blob/main/docs/source/platforms/reachy_mini/get_started.md)、[Apps 指南](https://huggingface.co/docs/reachy_mini/en/SDK/apps)、[故障排除](https://huggingface.co/docs/reachy_mini/en/troubleshooting)、[Python SDK 源码元数据](https://github.com/pollen-robotics/reachy_mini/blob/main/pyproject.toml)。

Official references: [SDK Installation Guide](https://huggingface.co/docs/reachy_mini/en/SDK/installation), [Wireless Quickstart](https://github.com/pollen-robotics/reachy_mini/blob/main/docs/source/platforms/reachy_mini/get_started.md), [Apps Guide](https://huggingface.co/docs/reachy_mini/en/SDK/apps), [Troubleshooting](https://huggingface.co/docs/reachy_mini/en/troubleshooting), and the [Python SDK source metadata](https://github.com/pollen-robotics/reachy_mini/blob/main/pyproject.toml).

