"""Native messaging helper for Ask This Video for YouTube.

The browser starts this program and talks to it over stdin and stdout. Only the extension
listed in the host manifest may do so. It downloads videos with yt-dlp and, if
faster-whisper is installed, writes transcripts for videos that have no captions.
"""
import importlib.util
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

# Keep private copies of the protocol pipes and point the standard ones elsewhere. Stray prints
# would corrupt the protocol, and on Windows some libraries hang on import if they inspect
# stdin while this program is waiting to read from it.
IN = os.fdopen(os.dup(0), "rb")
OUT = os.fdopen(os.dup(1), "wb")
_null = os.open(os.devnull, os.O_RDWR)
os.dup2(_null, 0)
os.dup2(_null, 1)

DOWNLOADS = Path.home() / "Downloads"
KINDS = {"best", "1080", "720", "audio", "transcript"}
MODELS = {"base", "small", "medium"}
VIDEO_ID = re.compile(r"[\w-]{11}")

_send_lock = threading.Lock()
_cancelled = set()
_folders = set()


class Cancelled(Exception):
    pass


def send(message):
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    with _send_lock:
        OUT.write(struct.pack("=I", len(data)) + data)
        OUT.flush()


def receive():
    head = IN.read(4)
    if len(head) < 4:
        return None
    return json.loads(IN.read(struct.unpack("=I", head)[0]))


def has(module):
    return importlib.util.find_spec(module) is not None


class Quiet:
    """Keeps yt-dlp off stdout."""

    def debug(self, _):
        pass

    info = warning = error = debug


def video_format(kind, ffmpeg):
    """yt-dlp options for each choice. Joining separate video and audio needs ffmpeg."""
    if kind in ("audio", "transcript"):
        opts = {"format": "bestaudio[ext=m4a]/bestaudio/best"}
        if kind == "audio" and ffmpeg:
            opts["postprocessors"] = [
                {"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "0"}
            ]
        return opts
    cap = "" if kind == "best" else f"[height<={kind}]"
    if not ffmpeg:
        return {"format": f"best{cap}[ext=mp4]/best{cap}/best"}
    opts = {"format": f"bestvideo{cap}+bestaudio/best{cap}/best"}
    if kind != "best":
        # H.264 and AAC play almost everywhere.
        opts |= {"format_sort": [f"res:{kind}", "vcodec:h264", "acodec:m4a"], "merge_output_format": "mp4"}
    else:
        opts |= {"merge_output_format": "mp4/mkv"}
    return opts


def fetch(job, video, kind, folder, work):
    """Download into `work`, move the finished file to `folder`, and return its path."""
    from yt_dlp import YoutubeDL

    def check(_=None):
        if job in _cancelled:
            raise Cancelled

    last = {"at": -1.0}

    def on_progress(d):
        check()
        if d["status"] == "finished":
            send({"type": "progress", "job": job, "text": "Finishing"})
            return
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        if d["status"] != "downloading" or not total:
            return
        part = d["downloaded_bytes"] / total
        if abs(part - last["at"]) >= 0.01:
            last["at"] = part
            has_video = (d.get("info_dict") or {}).get("vcodec") not in (None, "none")
            send({
                "type": "progress", "job": job, "part": part,
                "text": "Downloading video" if has_video else "Downloading audio",
            })

    options = {
        "logger": Quiet(),
        "noprogress": True,
        "noplaylist": True,
        "paths": {"home": str(folder), "temp": str(work)},
        # The resolution keeps different qualities of one video from being mistaken for each other.
        "outtmpl": "%(title).120B [%(id)s]" + ("" if kind in ("audio", "transcript") else " %(height)sp") + ".%(ext)s",
        "windowsfilenames": True,
        "progress_hooks": [on_progress],
        "postprocessor_hooks": [check],
        "match_filter": lambda info, **_: "Live streams cannot be downloaded until they end." if info.get("is_live") else None,
        # YouTube needs a JavaScript runtime; use whichever is installed.
        "js_runtimes": {"deno": {}, "node": {}},
        **video_format(kind, shutil.which("ffmpeg")),
    }
    check()
    with YoutubeDL(options) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video}")
    done = (info or {}).get("requested_downloads")
    if not done:
        raise RuntimeError("This video cannot be downloaded. Live streams have to end first.")
    return Path(done[0]["filepath"])


def transcribe(job, audio, size):
    from faster_whisper import WhisperModel

    send({"type": "progress", "job": job, "text": "Loading the speech model (the first time downloads it)"})
    model = WhisperModel(size, device="cpu", compute_type="int8")
    segments, info = model.transcribe(str(audio), vad_filter=True)
    batch = []
    for s in segments:
        if job in _cancelled:
            raise Cancelled
        if s.text.strip():
            batch.append({"t": round(s.start, 1), "text": s.text.strip()})
        if len(batch) >= 100:
            send({"type": "segments", "job": job, "segments": batch})
            batch = []
        send({"type": "progress", "job": job, "text": "Writing the transcript", "part": min(1, s.end / (info.duration or s.end))})
    send({"type": "segments", "job": job, "segments": batch})


def explain(error):
    text = re.sub(r"\x1b\[[0-9;]*m", "", str(error)).removeprefix("ERROR: ").strip()
    text = re.sub(r"^\[[^\]]+\] [\w-]{11}: ", "", text).split("\n")[0][:300]
    return text or type(error).__name__


def run(job, video, kind, model):
    work = Path(tempfile.mkdtemp(prefix="yca-"))
    _folders.add(work)
    try:
        if kind == "transcript":
            transcribe(job, fetch(job, video, kind, work, work), model)
            send({"type": "done", "job": job})
        else:
            DOWNLOADS.mkdir(exist_ok=True)
            path = fetch(job, video, kind, DOWNLOADS, work)
            send({"type": "done", "job": job, "file": str(path)})
    except Cancelled:
        send({"type": "cancelled", "job": job})
    except Exception as e:  # noqa: BLE001 - every failure must reach the user
        send({"type": "cancelled", "job": job} if job in _cancelled else {"type": "error", "job": job, "text": explain(e)})
    finally:
        _folders.discard(work)
        shutil.rmtree(work, ignore_errors=True)


def show(file):
    """Reveal a finished download, and nothing outside the Downloads folder."""
    path = Path(file).resolve()
    if path.parent != DOWNLOADS.resolve() or not path.is_file():
        send({"type": "missing-file"})
    elif sys.platform == "win32":
        subprocess.Popen(f'explorer /select,"{path}"')
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path.parent)])


def sweep():
    """Remove partial files left behind if the browser was closed during a download."""
    for old in Path(tempfile.gettempdir()).glob("yca-*"):
        if time.time() - old.stat().st_mtime > 86400:
            shutil.rmtree(old, ignore_errors=True)


def main():
    sweep()
    while (m := receive()) is not None:
        cmd = m.get("cmd")
        if cmd == "hello":
            from yt_dlp.version import __version__

            send({
                "type": "hello", "ytdlp": __version__,
                "ffmpeg": bool(shutil.which("ffmpeg")), "whisper": has("faster_whisper"),
            })
        elif cmd == "start" and VIDEO_ID.fullmatch(str(m.get("video"))) and m.get("kind") in KINDS:
            model = m.get("model") if m.get("model") in MODELS else "small"
            threading.Thread(target=run, args=(str(m["job"]), m["video"], m["kind"], model), daemon=True).start()
        elif cmd == "cancel":
            _cancelled.add(str(m.get("job")))
        elif cmd == "show":
            show(str(m.get("file")))
    # The browser has gone. Stop the work and tidy up.
    for work in list(_folders):
        shutil.rmtree(work, ignore_errors=True)
    os._exit(0)


if __name__ == "__main__":
    main()
