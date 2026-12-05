# Reachy Mini Self-Test

At startup, the self-test enables the motors and extends Reachy's head before checking the daemon API. It then runs staged test items for API inventory, camera, configured Piper greetings, motion and expression playback, and Wi-Fi status speech. After each item, the shared `tts.py` module speaks “API/camera/greeting/motion/Wi-Fi test OK” or “... test failed” in English. The greeting stage sets the speaker volume to 100 and uses local Piper ONNX voices to speak each configured greeting. The motion item continues from the already extended pose, gently moves head yaw, pitch, and roll, body yaw, and both antennas, then plays the `cheerful1`, `loving1`, and `laughing1` recorded expressions with their bundled sound effects. Reachy stays awake through the Wi-Fi announcement. The Wi-Fi item speaks the connected SSID, a Wi-Fi-interface IPv4 address, and whether that interface has an IPv6 address. If Wi-Fi is disconnected, it asks the user to connect through the Reachy app. Only after the Wi-Fi details and “Wi-Fi test OK/failed” report does Reachy return to sleep and disable its motors. The speaker volume remains at 100 after the self-test.

Each stage lives in a `testitem-<name>.py` file. `selftest.py` runs the stages in order and writes their individual results to the JSON report. Shared Piper synthesis, playback, and English test-result announcements live in `tts.py`; daemon and safety helpers live in `selftest_common.py`.

Piper prepares up to two greeting WAVs concurrently during the API and camera checks to reduce pauses before Japanese and Chinese speech. Playback keeps the configured language order. The report records synthesis and wait times and the completion time for each greeting. Each API endpoint and test stage also prints and records its completion time. Temporary WAVs are removed after playback. At the end of the run, the self-test sends at most one sleep movement and verifies the SDK's sleep pose and motor state.

The current robot at `192.168.111.101` runs daemon `1.15.0`. Its OpenAPI document lists endpoints for apps, daemon status and control, camera and media, motors, movement, robot state and IMU, kinematics, audio and volume, Wi-Fi, NFC, Hugging Face authentication, and telemetry. The self-test reports the current GET route inventory from `/openapi.json` so it follows the daemon version installed on the robot.

Before moving, the self-test loads all three emotion clips and verifies their bundled sound files are present. The motion angles are intentionally small. Progress is printed as each movement and expression plays. These actions run on every boot because the systemd unit is enabled, so make sure the robot has clear space around its head and antennas.

The API checks use `GET /api/daemon/status`, `GET /api/motors/status`, `GET /api/camera/specs`, `GET /api/media/status`, `GET /api/state/full`, `GET /api/state/imu`, `GET /api/state/present_head_pose`, `GET /api/state/present_body_yaw`, `GET /api/state/present_antenna_joint_positions`, and `GET /api/kinematics/info`. App, app-lock, direction-of-arrival, volume, Wi-Fi, and NFC status routes are optional checks. The camera is checked with `ReachyMini(media_backend="default").media.get_frame()` in the robot's `/venvs/apps_venv` environment.

自检开始时先启用电机并展开头部，然后按阶段检查 daemon API、相机、Piper 问候语、动作与表情、Wi-Fi 状态。每阶段结束后，共用的 `tts.py` 会用英语播报“API/camera/greeting/motion/Wi-Fi test OK”或对应的“test failed”。问候语阶段先把扬声器音量设为 100，再依配置用本地 Piper ONNX 声音逐条播报问候语。动作阶段沿用已展开姿态，小幅活动头部、身体和两根天线，再播放 `cheerful1`、`loving1`、`laughing1` 及配套音效。机器人会保持唤醒姿态，直到 Wi-Fi 阶段播报连接的 SSID、仅从无线网卡读取的 IPv4 地址、IPv6 状态和阶段结果；未连接时会提示使用 Reachy app 连接。全部 Wi-Fi 信息播完后，机器人再回到休眠姿态并禁用电机。扬声器音量保持为 100。

每个阶段存放于一个 `testitem-<名称>.py` 文件。`selftest.py` 按顺序执行并把每阶段结果写入 JSON 报告；Piper 合成、播放和英语结果播报共用函数放在 `tts.py`，daemon 与安全清理共用函数放在 `selftest_common.py`。

Piper 在检查 API 和相机时最多并行合成两条问候语，以减少日语和中文播报前的停顿。问候仍按配置语言顺序播放。报告会记录每条问候语的合成、等待和完成时间。每个 API 接口及测试阶段也会在控制台打印并在报告中记录完成时间。临时 WAV 播完即清理。自检结束时最多发出一次收头指令，并核验 SDK 的睡眠姿态及电机状态。

动作开始前会先加载这三个表情，并确认对应音效文件已缓存；动作角度较小，执行过程中会逐步输出进度。systemd 单元已设为开机运行，因此每次重启都会执行这些动作，请确保机器人头部和天线周围有活动空间。

The systemd unit `reachy-mini-selftest.service` waits for the daemon API to respond and runs once per boot when enabled. A failed self-test stays failed for inspection. Each run writes the latest JSON report to `~/apps/logs/selftest-last.json`. View progress and console output with `journalctl -u reachy-mini-selftest.service`.

启用开机自检后，systemd 单元 `reachy-mini-selftest.service` 会等待 daemon API 响应，然后每次开机执行一次。自检失败时保留失败状态供排查。每次运行都会把最新 JSON 报告写入 `~/apps/logs/selftest-last.json`，并将进度和完整输出记入 `journalctl -u reachy-mini-selftest.service`。

## Piper voice setup

The runtime and downloaded voices are local-only and ignored by Git. Install the Piper and FFmpeg arm64 runtime, then download all configured default voices:

```sh
cd ~/apps/selftest
./set_local_env.sh -install
./voice_model.sh -defaults
./set_local_env.sh -status
./voice_model.sh -list
```

The installer currently supports Linux `aarch64`/`arm64` and installs Piper's Mandarin (`zh`) and Japanese (`ja`) phonemizer extras. It stages a replacement runtime before switching it into place, pins the FFmpeg build, and verifies its SHA-256 digest; a failed installation keeps the previous runtime. The first Chinese synthesis caches G2PW pronunciation data under the ignored `models/.piper-data/` directory, using a pinned Hugging Face revision and archive digest; this cache survives runtime reinstalls. `-clear` removes only `runtime/`; downloaded voices and the phonemizer cache in `models/` remain. The voice downloader accepts a Hugging Face folder URL containing one Piper `.onnx` file or a direct `.onnx` file URL. It resolves branch names such as `main` to a commit, caps download sizes, verifies Hugging Face file metadata and digests, downloads the matching `.onnx.json` config, and installs the model and config together.

`voice_model.sh -defaults` reads every language's `default` voice in `.env.example`, finds the matching voice in the official Piper Hugging Face index, and downloads the models. To customize the greeting list or pin voices, copy `.env.example` to `.env`; the self-test then speaks every language entry in `.env`. Without `.env`, it speaks every entry in `.env.example`. Each language entry must have both a `default` voice name and a `greeting` string, for example:

```json
{
  "en_gb": {
    "default": "Jenny Dioco",
    "greeting": "Hello, this is Reachy."
  },
  "zh_cn": {
    "default": "xiao_ya",
    "greeting": "你好，我是里奇。"
  }
}
```

`voice_model.sh -list` shows the installed language, voice and quality. The self-test records every greeting, selected voice, and confirmed speaker volume in the JSON run report.

## Piper 声音准备

运行环境和下载的声音只保存在本地，并已加入 Git 忽略规则。安装 Piper 与 FFmpeg 的 arm64 runtime，再下载全部默认声音：

```sh
cd ~/apps/selftest
./set_local_env.sh -install
./voice_model.sh -defaults
./set_local_env.sh -status
./voice_model.sh -list
```

安装脚本目前支持 Linux `aarch64`/`arm64`，并安装 Piper 的普通话（`zh`）和日语（`ja`）音素转换扩展。它会先暂存新的 runtime，再切换到安装目录；FFmpeg 构建版本固定并验证 SHA-256，因此安装失败时会保留当前可用的 runtime。首次合成中文时会把 G2PW 发音数据缓存到已忽略的 `models/.piper-data/`，并固定 Hugging Face revision 与归档摘要；runtime 重装不会清除这个缓存。`-clear` 只删除 `runtime/`，保留 `models/` 中的声音和音素转换缓存。`voice_model.sh -add` 接受只含一个 Piper `.onnx` 文件的 Hugging Face 文件夹链接，也接受直接的 `.onnx` 文件链接；下载时会将 `main` 等分支名解析为固定 commit，限制文件大小并核验 Hugging Face 元数据和摘要，最后将模型和配套 `.onnx.json` 配置整体安装。

`voice_model.sh -defaults` 会读取 `.env.example` 中每个语言的 `default` 声音，在 Piper 官方 Hugging Face 声音索引中找到对应模型并下载。如需自定义播报语言或固定声音，将 `.env.example` 复制为 `.env`；自检会遍历 `.env` 中的每种语言并播报对应问候语。没有 `.env` 时会遍历 `.env.example`。每个语言项都需要 `default` 声音名称和 `greeting` 文本，例如：

```json
{
  "en_gb": {
    "default": "Jenny Dioco",
    "greeting": "你好，我是 Reachy。"
  },
  "zh_cn": {
    "default": "xiao_ya",
    "greeting": "你好，我是里奇。"
  }
}
```

`voice_model.sh -list` 会列出语言、声音和质量。自检 JSON 报告会记录每条问候语、选用的声音和确认后的扬声器音量。

Install or update the unit after copying this directory to `~/apps/selftest/`:

```sh
sudo install -m 644 ~/apps/selftest/reachy-mini-selftest.service /etc/systemd/system/reachy-mini-selftest.service
sudo systemctl daemon-reload
sudo systemctl enable --now reachy-mini-selftest.service
```

The Reachy Mini daemon documents its REST/OpenAPI routes at `http://<robot-ip>:8000/docs` and camera-frame access in the Python SDK guide.

- [Reachy Mini REST API](https://github.com/pollen-robotics/reachy_mini/blob/main/docs/source/API/rest-api.mdx)
- [Reachy Mini Python SDK](https://github.com/pollen-robotics/reachy_mini/blob/main/docs/source/SDK/python-sdk.md)
