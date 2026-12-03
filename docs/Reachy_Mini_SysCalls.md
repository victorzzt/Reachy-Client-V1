# Reachy Mini SysCalls：测试与设备 API 摘要

本文依据仓库自检程序和语音客户端源码，按类别整理测试流程、Reachy Mini daemon REST 接口及 Python SDK 调用。示例来自项目实际使用的 API；动作示例会驱动硬件，运行前须确认机器人周围留有空间。

This document organizes the tests, Reachy Mini daemon REST endpoints, and Python SDK calls found in the repository’s self-test and voice client. Examples use APIs called by the project. Motion examples operate the robot, so ensure it has clear space before running them.

## 1. 测试阶段 / Test stages

开机自检依次启用电机并唤醒机器人、检查 daemon/API、读取相机画面、播放 Piper 问候、小幅移动头部/身体/天线并播放表情、读取并播报 Wi-Fi 状态，最后回到休眠姿态并禁用电机。每阶段结果写入 JSON，并播报英语 OK/failed 提示。

The boot self-test enables the motors and wakes the robot, checks daemon/API health, reads a camera frame, plays Piper greetings, gently moves the head/body/antennas and plays expressions, reads and announces Wi-Fi status, then returns to sleep and disables the motors. Each stage is recorded in JSON and followed by a spoken English result.

| 阶段 / Stage | 主要调用 / Main calls |
| --- | --- |
| daemon/API | GET /openapi.json, /api/daemon/status, /api/motors/status, /api/media/status, /api/state/*, /api/kinematics/info |
| 相机 / Camera | mini.media.get_frame(); GET /api/camera/specs |
| 问候 / Greetings | Piper 本地合成；Reachy 媒体播放；/api/volume/set、/api/volume/current |
| 动作与表情 / Motion | enable_motors(), wake_up(), goto_target(), play_move(), goto_sleep(), disable_motors() |
| Wi-Fi | GET /wifi/status；Linux iw 与 ip 命令查询无线网卡 |
| 语音客户端 / Voice client | Reachy 麦克风和扬声器媒体流；本地唤醒词；应用 WebSocket 会话 |

## 2. Reachy Mini 连接和 daemon REST / Connection and daemon REST

自检默认连接 http://127.0.0.1:8000，也可用环境变量 REACHY_DAEMON_URL 指定目标。它读取 /openapi.json 枚举当前版本 GET 路由，检查 daemon、motor、camera、media、full state、IMU、头部姿态、身体 yaw、天线关节位置和运动学信息。App、DOA、音量、Wi-Fi、NFC 状态是可选项。

The self-test defaults to http://127.0.0.1:8000, with REACHY_DAEMON_URL available to select another target. It reads /openapi.json to enumerate GET routes exposed by the installed version, then checks daemon, motor, camera, media, full state, IMU, head pose, body yaw, antenna joints, and kinematics. App, DOA, volume, Wi-Fi, and NFC checks are optional.

~~~python
import json
from urllib.request import Request, urlopen

DAEMON = "http://127.0.0.1:8000"

def get_json(path):
    request = Request(DAEMON + path, headers={"Accept": "application/json"})
    with urlopen(request, timeout=5) as response:
        payload = response.read()
        return response.status, json.loads(payload) if payload else None

status, daemon = get_json("/api/daemon/status")
print(status, daemon.get("state"), daemon.get("version"))

_, specification = get_json("/openapi.json")
for path, methods in specification["paths"].items():
    if "get" in methods:
        print(path, methods["get"].get("summary", ""))
~~~

Python SDK 通过 ReachyMini 连接。明确设置 host、port 和 connection_mode 可避免自动发现到其他设备；上下文管理器用于管理连接生命周期。

The Python SDK connects through ReachyMini. Specifying host, port, and connection_mode avoids accidentally discovering another device. The context manager manages the connection lifecycle.

~~~python
from reachy_mini import ReachyMini

with ReachyMini(
    host="127.0.0.1",
    port=8000,
    connection_mode="localhost_only",
    media_backend="default",
) as mini:
    print(mini.get_current_head_pose())
~~~

音量阶段 POST /api/volume/set 设置为 100，再 GET /api/volume/current 回读确认。daemon 运行在远程机器时，不应将运行客户端的本地网络地址当成机器人地址。

The volume stage POSTs /api/volume/set with target 100 and reads /api/volume/current to confirm it. When the daemon runs remotely, do not report the client’s local network addresses as the robot’s.

~~~python
import json
from urllib.request import Request, urlopen
from selftest_common import DAEMON_URL, get_json

request = Request(
    DAEMON_URL + "/api/volume/set",
    data=json.dumps({"volume": 100}).encode(),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urlopen(request, timeout=5) as response:
    print(response.status)
print(get_json("/api/volume/current"))
~~~

## 3. 相机 / Camera

相机测试通过默认媒体后端轮询 mini.media.get_frame()，最多等待 10 秒，检查返回图像 shape 并记录宽高；REST 端点 /api/camera/specs 提供相机规格状态。

The camera test polls mini.media.get_frame() through the default media backend for up to 10 seconds, validates the image shape, and records its dimensions. The REST endpoint /api/camera/specs provides camera specification status.

~~~python
import time
from reachy_mini import ReachyMini

with ReachyMini(media_backend="default") as mini:
    deadline = time.monotonic() + 10
    frame = mini.media.get_frame()
    while frame is None and time.monotonic() < deadline:
        time.sleep(0.25)
        frame = mini.media.get_frame()

if frame is None or not hasattr(frame, "shape") or len(frame.shape) < 2:
    raise RuntimeError("No valid camera frame")
height, width = frame.shape[:2]
print(width, height)
~~~

## 4. 动作、表情与清理 / Motion, expressions, and cleanup

动作阶段先 enable_motors() 和 wake_up()，再用 create_head_pose() 与 goto_target() 活动头部、身体 yaw 和两根天线。测试角度较小，以弧度传给 SDK；下例为向左动作。

The motion stage calls enable_motors() and wake_up(), then uses create_head_pose() and goto_target() to move the head, body yaw, and both antennas. The test uses small angles in radians; this snippet shows a look-left motion.

~~~python
import math
from reachy_mini import ReachyMini
from reachy_mini.utils import create_head_pose

with ReachyMini(media_backend="default") as mini:
    mini.enable_motors()
    mini.wake_up()
    try:
        mini.goto_target(
            head=create_head_pose(
                yaw=math.radians(-8),
                pitch=math.radians(3),
                roll=0.0,
                degrees=False,
                mm=False,
            ),
            body_yaw=math.radians(-10),
            antennas=[math.radians(30), math.radians(18)],
            duration=0.8,
        )
    finally:
        mini.goto_sleep()
        mini.disable_motors()
~~~

表情动作由 RecordedMoves 从 pollen-robotics/reachy-mini-emotions-library 加载。自检确认动作与音效文件已缓存后，以 play_move() 播放 cheerful1、loving1、laughing1。聊天回复动作会去除配套音效，避免覆盖语音。

Expressions are loaded with RecordedMoves from pollen-robotics/reachy-mini-emotions-library. After verifying that motion and sound files are cached, the self-test plays cheerful1, loving1, and laughing1 with play_move(). Chat reply actions omit the sidecar sound to avoid masking speech.

~~~python
from reachy_mini import ReachyMini
from reachy_mini.motion.recorded_move import RecordedMoves

library = RecordedMoves("pollen-robotics/reachy-mini-emotions-library")
move = library.get("cheerful1")

with ReachyMini(media_backend="default") as mini:
    mini.enable_motors()
    mini.wake_up()
    try:
        mini.play_move(move, initial_goto_duration=0.5)
    finally:
        mini.goto_sleep()
        mini.disable_motors()
~~~

清理阶段用 goto_sleep() 收回机器人，用 get_current_head_pose() 和 get_current_joint_positions() 读取姿态，再 disable_motors()。自检对睡眠姿态头部位置、旋转和天线角度做容差核验；出错后仍会尝试禁用电机。运行动作前需确认机器人周围无人、无障碍物。

Cleanup calls goto_sleep(), reads pose through get_current_head_pose() and get_current_joint_positions(), then calls disable_motors(). The self-test checks sleep-pose head position/rotation and antenna angles against tolerances, and still attempts to disable the motors after errors. Ensure no people or obstacles are close before running motion code.

~~~python
from selftest_common import create_reachy_mini

with create_reachy_mini() as mini:
    mini.enable_motors()
    mini.wake_up()
    try:
        head_pose = mini.get_current_head_pose()
        head_joints, antenna_joints = mini.get_current_joint_positions()
        print(head_pose, head_joints, antenna_joints)
    finally:
        mini.goto_sleep()
        mini.disable_motors()
~~~

## 5. Wi-Fi / Network diagnostics

Wi-Fi 阶段读取 GET /wifi/status 获取连接状态与 SSID。机器人本机运行时，再通过 iw dev 发现无线接口、iw dev <iface> link 确认 SSID，并以 ip -j -4/-6 addr show dev <iface> 读取该无线接口地址；报告仅含有效 Wi-Fi 地址，不会混入以太网地址。daemon 在远端时，不会将客户端本机接口误认为机器人接口。

The Wi-Fi stage reads GET /wifi/status for connection state and SSID. When running on the robot, it uses iw dev to find wireless interfaces, iw dev <iface> link to confirm the SSID, and ip -j -4/-6 addr show dev <iface> to read that wireless interface’s addresses. The report includes valid Wi-Fi addresses only, excluding Ethernet. If the daemon is remote, the client’s local interface is not mistaken for the robot’s.

~~~python
import json
import subprocess
from selftest_common import get_json

status, wifi = get_json("/wifi/status")
print(status, wifi)

print(subprocess.run(
    ["iw", "dev"], check=True, capture_output=True, text=True, timeout=5
).stdout)

interface = "wlan0"  # choose the interface associated with the reported SSID
for family in ("-4", "-6"):
    result = subprocess.run(
        ["ip", "-j", family, "addr", "show", "dev", interface],
        check=True, capture_output=True, text=True, timeout=5,
    )
    print(json.loads(result.stdout))
~~~

网络结果由 Piper 播报。如果 Wi-Fi 未连接，会提示通过 Reachy app 连接；连接时会播报 SSID、IPv4 和 IPv6 状态。

Piper speaks the network result. When Wi-Fi is disconnected, it prompts the operator to connect through the Reachy app; when connected, it announces the SSID, IPv4 address, and IPv6 status.

~~~python
from selftest_common import create_reachy_mini
from tts import speak_many

with create_reachy_mini() as mini:
    results = speak_many(["I am connected to the selected Wi-Fi network."], mini=mini)
print(results)
~~~

## 6. Piper 安装、声音模型和调用 / Piper installation, voices, and invocation

Piper 单独使用本地 runtime，不依赖系统 Python。当前脚本支持 Linux arm64，安装固定版本 piper-tts[zh,ja]==1.8.0 和带摘要校验的 FFmpeg。runtime 位于 src/selftest/runtime/，声音模型和中文 G2PW 缓存位于 src/selftest/models/。在设备 selftest 目录运行：

Piper uses its own local runtime and does not depend on system Python. The current installer supports Linux arm64 and pins piper-tts[zh,ja]==1.8.0 plus checksum-verified FFmpeg. Runtime files are under src/selftest/runtime/; voice models and the Chinese G2PW cache are under src/selftest/models/. From the device’s selftest directory, run:

~~~sh
cd ~/apps/selftest
./set_local_env.sh -install
./voice_model.sh -defaults
./set_local_env.sh -status
./voice_model.sh -list
~~~

声音与问候语可在 .env 中定制；缺省读取 .env.example。每种语言设置 default 声音名和 greeting 文本。voice_model.sh -add <Hugging Face URL> 接受含单个 Piper .onnx 文件的模型目录或直接 .onnx 链接。set_local_env.sh -clear 仅删除 runtime，保留模型和 G2PW 缓存。

Customize voices and greetings in .env; otherwise .env.example is used. Each language entry sets a default voice name and greeting text. voice_model.sh -add <Hugging Face URL> accepts a model folder containing one Piper .onnx file or a direct .onnx URL. set_local_env.sh -clear removes only the runtime and preserves models and the G2PW cache.

~~~json
{
  "en_gb": {
    "default": "Jenny Dioco",
    "greeting": "Hello, I am ready."
  },
  "zh_cn": {
    "default": "xiao_ya",
    "greeting": "你好，我准备好了。"
  }
}
~~~

源码中 load_speech_plan() 校验配置并解析声音模型；synthesize_speech(text, voice, output_path) 调用本地 Piper venv 中的 python -m piper 生成 WAV。中文 Pinyin 声音会准备固定版本且校验摘要的 G2PW 缓存。prepare_speech() 管理合成队列和临时 WAV，可在 API/相机阶段后台预合成；play_prepared_speech() 顺序播放并删除临时文件。

In the source, load_speech_plan() validates configuration and resolves voice models. synthesize_speech(text, voice, output_path) runs python -m piper from the local Piper venv to create a WAV. Chinese Pinyin voices prepare the pinned, checksum-verified G2PW cache. prepare_speech() manages the synthesis queue and temporary WAVs, with optional background synthesis during API/camera checks. play_prepared_speech() plays them in order and deletes temporary files.

~~~python
from selftest_common import create_reachy_mini
from piper_tts import load_speech_plan
from tts import (
    play_prepared_speech, prepare_speech, set_speaker_volume_to_max,
)

plan = load_speech_plan()
messages = [(item["text"], item["voice"]) for item in plan["speeches"]]

with create_reachy_mini() as mini:
    set_speaker_volume_to_max()
    with prepare_speech(messages, background=True) as prepared:
        results = play_prepared_speech(prepared, mini=mini)

print(results)
~~~

单条语音也可通过 synthesize_speech() 生成，然后调用 play_wav() 播放。play_wav() 使用随 runtime 安装的 FFmpeg 转换到扬声器采样率的 mono float32 PCM，再经 mini.media.start_playing()、push_audio_sample()、stop_playing() 流式播放。便捷封装 speak() 与 speak_many() 负责合成、播放和临时文件清理。

A single utterance can also be synthesized with synthesize_speech() and played with play_wav(). The latter uses bundled FFmpeg to convert to mono float32 PCM at the speaker sample rate, then streams it through mini.media.start_playing(), push_audio_sample(), and stop_playing(). The speak() and speak_many() wrappers handle synthesis, playback, and temporary-file cleanup.

~~~python
from pathlib import Path
from selftest_common import create_reachy_mini
from piper_tts import load_speech_plan, synthesize_speech, play_wav

speech = load_speech_plan()["speeches"][0]
wav_path = Path("/tmp/reachy-greeting.wav")
synthesize_speech(speech["text"], speech["voice"], wav_path)
try:
    with create_reachy_mini() as mini:
        play_wav(wav_path, mini)
finally:
    wav_path.unlink(missing_ok=True)
~~~

更短的项目内单句调用：

Shorter one-line project call:

~~~python
from tts import speak

result = speak("Hello, I am ready.")
print(result)
~~~

## 7. 实时语音客户端 / Streaming voice client

Reachy OS 客户端使用 ReachyMini(media_backend="default")；SSH tunnel 模拟器配置则是 host="127.0.0.1"、port=8000、connection_mode="network"、media_backend="local"。主程序启动录音和播放，退出时停止两路媒体流。

On Reachy OS, the client uses ReachyMini(media_backend="default"). For a simulator through an SSH tunnel, it uses host="127.0.0.1", port=8000, connection_mode="network", media_backend="local". The client starts recording and playback, then stops both media streams at exit.

~~~python
from reachy_mini import ReachyMini

with ReachyMini(media_backend="default") as mini:
    mini.media.start_recording()
    mini.media.start_playing()
    try:
        sample = mini.media.get_audio_sample()
        frame = mini.media.get_frame()
        print(sample is not None, frame is not None)
    finally:
        mini.media.stop_recording()
        mini.media.stop_playing()
~~~

麦克风样本由 get_audio_sample() 读取，采样率通过 get_input_audio_samplerate() 获得；项目 microphone_pcm() 转成 16 kHz mono s16le。WakeWordDetector.feed() 在本地检测唤醒词，唤醒前音频不会上传；检测成功后应用才建立后端 WebSocket 会话。BackendConversation 负责 JWT/WebSocket 与音频队列，回复音频经 mini.media.push_audio_sample() 播放。这些会话类属于客户端代码，不是 Reachy SDK 的 REST API。

Microphone samples come from get_audio_sample(), and get_input_audio_samplerate() provides their sample rate. The client helper microphone_pcm() converts them to 16 kHz mono s16le. WakeWordDetector.feed() detects the wake word locally; audio is not uploaded before detection, and only then does the app open the backend WebSocket session. BackendConversation handles JWT/WebSocket and the audio queue, while mini.media.push_audio_sample() plays replies. These session classes are application code, not Reachy SDK REST APIs.

~~~python
from reachy_mini import ReachyMini
from audio import microphone_pcm
from wakeword import WakeWordDetector

with ReachyMini(media_backend="default") as mini:
    mini.media.start_recording()
    detector = WakeWordDetector()
    sample_rate = mini.media.get_input_audio_samplerate()
    try:
        sample = mini.media.get_audio_sample()
        if sample is not None:
            pcm = microphone_pcm(sample, sample_rate)
            detected, trailing_audio = detector.feed(pcm)
            if detected:
                print("Start the backend session and forward trailing_audio")
    finally:
        mini.media.stop_recording()
~~~

## 8. 源码与排查入口 / Source and diagnostics

自检入口为 src/selftest/selftest.py；阶段脚本为 testitem-api.py、testitem-camera.py、testitem-greeting.py、testitem-motion.py、testitem-wifi.py。REST 和设备连接辅助在 selftest_common.py，Piper 封装在 tts.py，ONNX 合成和媒体播放实现位于 piper_tts.py。

The self-test entry point is src/selftest/selftest.py; stage scripts are testitem-api.py, testitem-camera.py, testitem-greeting.py, testitem-motion.py, and testitem-wifi.py. REST and device connection helpers are in selftest_common.py, Piper wrappers in tts.py, and ONNX synthesis/media playback in piper_tts.py.

daemon 文档位于 http://<robot-ip>:8000/docs，OpenAPI JSON 位于 http://<robot-ip>:8000/openapi.json。systemd 自检日志可用 journalctl -u reachy-mini-selftest.service 查看，最新 JSON 报告为 ~/apps/logs/selftest-last.json。

Daemon documentation is at http://<robot-ip>:8000/docs, with OpenAPI JSON at http://<robot-ip>:8000/openapi.json. Inspect systemd self-test logs with journalctl -u reachy-mini-selftest.service; the latest JSON report is ~/apps/logs/selftest-last.json.

