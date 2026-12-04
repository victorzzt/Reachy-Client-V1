"""Reachy Mini app wrapper for the existing chat client and its web console."""

from __future__ import annotations

import asyncio
import json
import sys
import threading
from collections import deque
from pathlib import Path
from typing import TextIO

from fastapi import Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from reachy_mini import ReachyMini, ReachyMiniApp


CHAT_DIR = Path(__file__).resolve().parents[2] / "chat"
if str(CHAT_DIR) not in sys.path:
    sys.path.insert(0, str(CHAT_DIR))


class TextMessage(BaseModel):
    text: str


class EventHub:
    """Bounded, thread-safe event history shared by the app and browser stream."""

    def __init__(self, max_events: int = 500) -> None:
        self._condition = threading.Condition()
        self._events: deque[dict] = deque(maxlen=max_events)
        self._next_id = 1

    def publish(self, kind: str, data: object) -> dict:
        with self._condition:
            event = {"id": self._next_id, "kind": kind, "data": data}
            self._next_id += 1
            self._events.append(event)
            self._condition.notify_all()
            return event

    def snapshot(self, *, kind: str | None = None) -> tuple[int, list[dict]]:
        with self._condition:
            events = [
                event for event in self._events if kind is None or event["kind"] == kind
            ]
            return self._next_id - 1, events

    def wait_after(self, event_id: int, timeout: float = 15.0) -> list[dict]:
        with self._condition:
            if not any(event["id"] > event_id for event in self._events):
                self._condition.wait(timeout=timeout)
            return [event for event in self._events if event["id"] > event_id]


class ConsoleMirror:
    """Write to the original stream and mirror complete lines into the web log."""

    def __init__(self, original: TextIO, hub: EventHub) -> None:
        self.original = original
        self.hub = hub
        self.pending = ""
        self._lock = threading.Lock()

    @property
    def encoding(self) -> str | None:
        return getattr(self.original, "encoding", None)

    @property
    def errors(self) -> str | None:
        return getattr(self.original, "errors", None)

    def write(self, value: str) -> int:
        with self._lock:
            written = self.original.write(value)
            self.pending += value
            while "\n" in self.pending:
                line, self.pending = self.pending.split("\n", 1)
                self.hub.publish("log", line.rstrip("\r"))
            return written

    def flush(self) -> None:
        with self._lock:
            self.original.flush()
            if self.pending:
                self.hub.publish("log", self.pending)
                self.pending = ""

    def isatty(self) -> bool:
        return self.original.isatty()

    def fileno(self) -> int:
        return self.original.fileno()


class ChatApp(ReachyMiniApp):
    """Run the existing voice chat engine and expose its log to the app page."""

    custom_app_url: str | None = "http://0.0.0.0:8042"

    def __init__(self) -> None:
        super().__init__()
        self.hub = EventHub()
        self.interaction = None
        self.robot_connected = False
        self._routes_registered = False

    def _register_routes(self) -> None:
        if self._routes_registered:
            return

        @self.settings_app.get("/api/status")
        def status() -> dict:
            return {
                "robot_connected": self.robot_connected,
                "robot_name": "Reachy Mini",
                "chat_state": getattr(self.interaction, "state", "starting"),
            }

        @self.settings_app.get("/api/history")
        def history() -> dict:
            cursor, events = self.hub.snapshot(kind="log")
            return {"cursor": cursor, "events": events[-150:]}

        @self.settings_app.get("/api/events")
        def events(
            after: int = 0,
            last_event_id: int | None = Header(default=None, alias="Last-Event-ID"),
        ) -> StreamingResponse:
            cursor = last_event_id if last_event_id is not None else after

            def stream():
                nonlocal cursor
                while True:
                    batch = self.hub.wait_after(cursor)
                    if not batch:
                        yield ": keep-alive\n\n"
                        continue
                    for event in batch:
                        cursor = event["id"]
                        yield (
                            f"id: {cursor}\n"
                            f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                        )

            return StreamingResponse(
                stream(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

        @self.settings_app.post("/api/send")
        def send_text(message: TextMessage) -> dict:
            text = message.text.strip()
            if not text:
                raise HTTPException(status_code=400, detail="Message cannot be empty")
            if len(text) > 4000:
                raise HTTPException(status_code=413, detail="Message is too long")
            if self.interaction is None:
                raise HTTPException(status_code=503, detail="Chat is still starting")
            self.interaction.submit_web_text(text)
            return {"accepted": True}

        self._routes_registered = True

    def run(self, reachy_mini: ReachyMini, stop_event: threading.Event) -> None:
        """Start the browser routes and run the original wake-word chat loop."""
        from interaction import VoiceInteractionApp
        from wakeword import WakeWordDetector

        self._register_routes()
        self.robot_connected = True
        original_stdout = sys.stdout
        original_stderr = sys.stderr
        sys.stdout = ConsoleMirror(original_stdout, self.hub)
        sys.stderr = ConsoleMirror(original_stderr, self.hub)
        self.hub.publish("log", "Reachy Chat app started; connecting chat engine.")

        try:
            wakeword = WakeWordDetector()
            self.interaction = VoiceInteractionApp(reachy_mini, wakeword)
            media = reachy_mini.media
            recording_started = False
            playback_started = False
            try:
                media.start_recording()
                recording_started = True
                media.start_playing()
                playback_started = True
                asyncio.run(
                    self.interaction.run(
                        enable_console=False, stop_event=stop_event
                    )
                )
            finally:
                if recording_started:
                    media.stop_recording()
                if playback_started:
                    media.stop_playing()
        finally:
            sys.stdout.flush()
            sys.stderr.flush()
            sys.stdout = original_stdout
            sys.stderr = original_stderr


if __name__ == "__main__":
    app = ChatApp()
    try:
        app.wrapped_run()
    except KeyboardInterrupt:
        app.stop()
