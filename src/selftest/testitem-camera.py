"""第二阶段：确认 Reachy 相机能在限定时间内返回有效画面。

Stage two confirms that Reachy's camera returns a valid frame within the timeout.
"""

from __future__ import annotations

import time


CAMERA_TIMEOUT_SECONDS = 10


def check_camera_frame() -> dict:
    """连接媒体接口并轮询相机，验证画面格式后返回尺寸信息。

    Connect to the media API, wait for a camera frame, validate its shape, and return
    its dimensions.
    """
    from selftest_common import create_reachy_mini

    deadline = time.monotonic() + CAMERA_TIMEOUT_SECONDS
    with create_reachy_mini(media_backend="default") as mini:
        frame = mini.media.get_frame()
        while frame is None and time.monotonic() < deadline:
            time.sleep(0.25)
            frame = mini.media.get_frame()

    if frame is None:
        raise RuntimeError("Camera did not return a frame within the timeout")
    if not hasattr(frame, "shape") or len(frame.shape) < 2:
        raise RuntimeError("Camera returned a frame with an unexpected format")

    return {
        "width": int(frame.shape[1]),
        "height": int(frame.shape[0]),
        "shape": [int(dimension) for dimension in frame.shape],
    }
