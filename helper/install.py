"""Set up the download helper for the current user.

    python install.py             install or update yt-dlp and register the helper
    python install.py --whisper   also install faster-whisper, for videos without captions
    python install.py --remove    unregister the helper and delete its packages

Everything is kept in this folder's .venv. Your other Python packages are not touched.
"""
import argparse
import json
import shutil
import subprocess
import sys
import venv
from pathlib import Path

NAME = "com.rishpraveen.youtube_context_analyzer"
EXTENSION = "nhicpkhgkbgeahodoelboidcdbjhgggn"  # fixed by "key" in manifest.json
HERE = Path(__file__).resolve().parent
VENV = HERE / ".venv"
WINDOWS = sys.platform == "win32"
PYTHON = VENV / ("Scripts/python.exe" if WINDOWS else "bin/python")
LAUNCHER = HERE / ("host.bat" if WINDOWS else "host.sh")
MANIFEST = HERE / f"{NAME}.json"

# Newer PyAV releases removed an option that faster-whisper 1.2 still passes.
WHISPER = ["faster-whisper", "av<17"]

REGISTRY = [
    rf"Software\{browser}\NativeMessagingHosts\{NAME}"
    for browser in (r"Google\Chrome", r"Microsoft\Edge", "Chromium", r"BraveSoftware\Brave-Browser")
]


def browser_folders():
    home = Path.home()
    if sys.platform == "darwin":
        base = home / "Library/Application Support"
        names = ["Google/Chrome", "Microsoft Edge", "Chromium", "BraveSoftware/Brave-Browser"]
    else:
        base = home / ".config"
        names = ["google-chrome", "microsoft-edge", "chromium", "BraveSoftware/Brave-Browser"]
    return [base / n / "NativeMessagingHosts" for n in names if (base / n).is_dir()]


def install(whisper):
    if not PYTHON.exists():
        print("Creating a private Python environment...")
        venv.create(VENV, with_pip=True)
    packages = ["yt-dlp[default]"] + (WHISPER if whisper else [])
    print("Installing", ", ".join(packages), "...")
    subprocess.run([PYTHON, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--upgrade", *packages], check=True)

    if WINDOWS:
        LAUNCHER.write_text('@echo off\r\n"%~dp0.venv\\Scripts\\python.exe" -u "%~dp0host.py"\r\n', newline="")
    else:
        LAUNCHER.write_text('#!/bin/sh\ncd "$(dirname "$0")" && exec .venv/bin/python -u host.py\n')
        LAUNCHER.chmod(0o755)
    manifest = json.dumps({
        "name": NAME,
        "description": "Downloads videos for Ask This Video for YouTube",
        "path": str(LAUNCHER),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{EXTENSION}/"],
    }, indent=2)
    MANIFEST.write_text(manifest, encoding="utf-8")

    if WINDOWS:
        import winreg

        for key in REGISTRY:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as k:
                winreg.SetValueEx(k, "", 0, winreg.REG_SZ, str(MANIFEST))
    else:
        for folder in browser_folders():
            folder.mkdir(exist_ok=True)
            (folder / MANIFEST.name).write_text(manifest, encoding="utf-8")

    if not shutil.which("ffmpeg"):
        print("\nffmpeg was not found. Downloads will work, but at lower quality and without MP3.")
        print("To fix that, install it:", "winget install ffmpeg" if WINDOWS else "use your package manager")
    if not shutil.which("deno") and not shutil.which("node"):
        print("\nYouTube downloads need Deno or Node.js. Install one from https://deno.com or https://nodejs.org")
    print("\nDone. Go back to the panel and try again. Keep this folder where it is.")


def remove():
    if WINDOWS:
        import winreg

        for key in REGISTRY:
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
            except FileNotFoundError:
                pass
    else:
        for folder in browser_folders():
            (folder / MANIFEST.name).unlink(missing_ok=True)
    for f in (LAUNCHER, MANIFEST):
        f.unlink(missing_ok=True)
    shutil.rmtree(VENV, ignore_errors=True)
    print("Removed. Your downloaded videos were not touched.")


if __name__ == "__main__":
    if sys.version_info < (3, 10):
        sys.exit("Python 3.10 or later is needed.")
    parser = argparse.ArgumentParser(description="Set up the download helper.")
    parser.add_argument("--whisper", action="store_true", help="also install faster-whisper")
    parser.add_argument("--remove", action="store_true", help="remove the helper")
    args = parser.parse_args()
    remove() if args.remove else install(args.whisper)
