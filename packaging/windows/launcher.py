"""Shared Lede desktop entrypoint for Windows (Edge + tray) and macOS (Cocoa)."""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import logging
from logging.handlers import RotatingFileHandler
import multiprocessing
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from collections.abc import Callable
from ctypes import wintypes
from pathlib import Path

# Support launching directly from source checkout during local verification.
if not getattr(sys, "frozen", False):
    _BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
    if str(_BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(_BACKEND_DIR))

os.environ["LEDE_SKIP_DEFAULT_APP"] = "1"

import uvicorn  # noqa: E402

from lede import __version__  # noqa: E402
from lede.config import (  # noqa: E402
    FRONTEND_DIST_DIR,
    get_bundle_root,
    get_launcher_config_path,
    get_state_dir,
    is_frozen,
    is_portable,
    load_config,
)
from lede.main import create_app  # noqa: E402
from lede.win_shell import open_directory  # noqa: E402

LOGGER = logging.getLogger("lede.launcher")
HOST = "127.0.0.1"
ERROR_ALREADY_EXISTS = 183
SHOW_WINDOW_MSG_NAME = "LedeShowMainWindow_v1"
TRAY_BALLOON_MSG_NAME = "LedeShowTrayBalloon_v1"
WM_CLOSE = 0x0010


def _consume_first_tray_hint() -> bool:
    """Return True once per installation/portable folder and persist the flag."""
    cfg_path = get_launcher_config_path()
    existing: dict = {}
    if cfg_path.is_file():
        try:
            loaded = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                existing = loaded
        except (OSError, ValueError):
            existing = {}
    if existing.get("tray_hint_shown") is True:
        return False
    existing["tray_hint_shown"] = True
    try:
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass
    return True


def _ensure_stdio() -> None:
    """Prevent windowed PyInstaller builds from crashing on None stdout/stderr."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


def _configure_logging(state_dir: Path) -> Path:
    state_dir.mkdir(parents=True, exist_ok=True)
    log_path = state_dir / "lede.log"
    handler = RotatingFileHandler(
        log_path, maxBytes=2 * 1024 * 1024, backupCount=2, encoding="utf-8"
    )
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
    handler.setFormatter(formatter)
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.handlers.clear()
    root.addHandler(handler)
    return log_path


def _show_error_box(title: str, message: str) -> None:
    if sys.platform == "win32":
        user32 = ctypes.windll.user32
        user32.MessageBoxW.argtypes = [wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.UINT]
        user32.MessageBoxW.restype = ctypes.c_int
        user32.MessageBoxW(None, message, title, 0x10)  # MB_ICONERROR
    elif sys.platform == "darwin":
        from AppKit import NSAlert, NSApplication

        NSApplication.sharedApplication()
        alert = NSAlert.alloc().init()
        alert.setMessageText_(title)
        alert.setInformativeText_(message)
        alert.runModal()
    else:
        print(f"{title}: {message}", file=sys.stderr)


def _prefer_chinese(data_dir: Path) -> bool:
    settings_path = data_dir / "settings.json"
    if settings_path.is_file():
        try:
            raw = json.loads(settings_path.read_text(encoding="utf-8-sig"))
            lang = raw.get("preferences", {}).get("language")
            if lang == "en":
                return False
            if lang == "zh":
                return True
        except (OSError, ValueError, AttributeError):
            pass
    if sys.platform == "win32":
        lang_id = ctypes.windll.kernel32.GetUserDefaultUILanguage()
        return (lang_id & 0x3FF) == 0x04  # LANG_CHINESE
    return True


def _pick_free_port(preferred: int) -> int:
    for port in (preferred, *range(preferred + 1, preferred + 30)):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0)
            try:
                sock.bind((HOST, port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((HOST, 0))
        return int(sock.getsockname()[1])


def _http_get_json(url: str, timeout: float = 1.5) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except (OSError, urllib.error.URLError, ValueError):
        return None
    return None


def _wait_for_server(url: str, server_thread: threading.Thread, timeout: float = 30.0) -> bool:
    deadline = time.monotonic() + timeout
    health_url = f"{url}/api/health"
    while time.monotonic() < deadline:
        if not server_thread.is_alive():
            return False
        data = _http_get_json(health_url, timeout=1.0)
        if data and data.get("ok") is True:
            return True
        time.sleep(0.15)
    return False


def _acquire_mutex(name: str) -> tuple[int, bool]:
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    handle = kernel32.CreateMutexW(None, False, name)
    err = ctypes.get_last_error()
    return int(handle or 0), err == ERROR_ALREADY_EXISTS


def _release_mutex(handle: int) -> None:
    if handle:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        kernel32.CloseHandle(wintypes.HANDLE(handle))


def _runtime_file(state_dir: Path) -> Path:
    return state_dir / "runtime.json"


def _write_runtime(
    state_dir: Path,
    url: str,
    port: int,
    data_dir: Path,
    *,
    tray_hwnd: int = 0,
    mode: str = "desktop",
) -> None:
    payload = {
        "url": url,
        "port": port,
        "pid": os.getpid(),
        "data_dir": str(data_dir),
        "tray_hwnd": tray_hwnd,
        "mode": mode,
    }
    _runtime_file(state_dir).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _ui_url(origin: str) -> str:
    # Existing installations may have cached "/" before the server started
    # sending no-store. Keep the origin (and local preferences) unchanged.
    return f"{origin.rstrip('/')}/?v={urllib.parse.quote(__version__, safe='')}"


def _activate_running_instance(state_dir: Path) -> bool:
    path = _runtime_file(state_dir)
    if not path.is_file():
        return False
    try:
        info = json.loads(path.read_text(encoding="utf-8"))
        url = str(info.get("url") or "").rstrip("/")
        tray_hwnd = int(info.get("tray_hwnd") or 0)
        mode = str(info.get("mode") or "browser")
    except (OSError, ValueError):
        return False
    if not url.startswith("http://127.0.0.1:"):
        return False
    health = _http_get_json(f"{url}/api/health", timeout=1.5)
    if not health or health.get("ok") is not True:
        return False

    if sys.platform == "darwin" and mode == "desktop":
        from AppKit import NSApplicationActivateIgnoringOtherApps, NSRunningApplication

        app = NSRunningApplication.runningApplicationWithProcessIdentifier_(int(info["pid"]))
        if app is not None:
            app.activateWithOptions_(NSApplicationActivateIgnoringOtherApps)
            return True

    if sys.platform == "win32" and mode == "desktop" and tray_hwnd:
        user32 = ctypes.windll.user32
        user32.IsWindow.argtypes = [wintypes.HWND]
        user32.IsWindow.restype = wintypes.BOOL
        user32.RegisterWindowMessageW.argtypes = [wintypes.LPCWSTR]
        user32.RegisterWindowMessageW.restype = wintypes.UINT
        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.PostMessageW.restype = wintypes.BOOL
        if user32.IsWindow(tray_hwnd):
            show_msg = user32.RegisterWindowMessageW(SHOW_WINDOW_MSG_NAME)
            user32.PostMessageW(tray_hwnd, show_msg, 0, 0)
            return True

    webbrowser.open(_ui_url(url))
    return True


def _filename_from_disposition(header: str, fallback: str) -> str:
    if header:
        m_utf8 = re.search(r"filename\*\s*=\s*UTF-8''([^;]+)", header, flags=re.IGNORECASE)
        if m_utf8:
            decoded = urllib.parse.unquote(m_utf8.group(1).strip().strip('"'))
            cleaned = os.path.basename(decoded).strip()
            if cleaned:
                return cleaned
        m_ascii = re.search(r'filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)', header, flags=re.IGNORECASE)
        if m_ascii:
            raw = (m_ascii.group(1) or m_ascii.group(2) or "").strip()
            cleaned = os.path.basename(raw).strip()
            if cleaned:
                return cleaned
    cleaned_fb = os.path.basename((fallback or "").strip())
    return cleaned_fb or "lede-export"


def _make_desktop_bridge(port: int, get_window: Callable[[], object], webview_mod):
    """Create a minimal JS bridge with zero object attributes for pywebview to crawl."""

    class DesktopBridge:
        __slots__ = ()

        def open_external(self, url: str) -> dict:
            value = str(url or "").strip()
            if not (value.startswith("https://") or value.startswith("http://")):
                return {"ok": False, "error": "Unsupported URL scheme"}
            webbrowser.open(value)
            return {"ok": True}

        def save_download(self, url: str, suggested_name: str = "") -> dict:
            value = str(url or "").strip()
            prefix = f"http://{HOST}:{port}/api/"
            if not value.startswith(prefix):
                return {"ok": False, "error": "Downloads are restricted to local Lede API endpoints."}
            win = get_window()
            if win is None:
                return {"ok": False, "error": "Window is not ready."}
            pending: Path | None = None
            try:
                with urllib.request.urlopen(value, timeout=300) as resp:
                    disposition = resp.headers.get("Content-Disposition", "")
                    default_name = _filename_from_disposition(disposition, suggested_name)
                    dialog_enum = getattr(webview_mod, "FileDialog", None)
                    save_mode = dialog_enum.SAVE if dialog_enum is not None else getattr(webview_mod, "SAVE_DIALOG")
                    chosen = win.create_file_dialog(save_mode, save_filename=default_name)
                    if not chosen:
                        return {"ok": False, "cancelled": True}
                    dest = chosen[0] if isinstance(chosen, (list, tuple)) else str(chosen)
                    if not dest:
                        return {"ok": False, "cancelled": True}
                    # Avoid loading a whole library into memory or overwriting a good backup on interruption.
                    with tempfile.NamedTemporaryFile(dir=Path(dest).parent, delete=False) as out:
                        pending = Path(out.name)
                        shutil.copyfileobj(resp, out, length=1024 * 1024)
                        expected = resp.headers.get("Content-Length")
                        if expected is not None and out.tell() != int(expected):
                            raise OSError("Incomplete download. Please retry.")
                pending.replace(dest)
                return {"ok": True, "path": dest}
            except urllib.error.HTTPError as exc:
                try:
                    detail = json.loads(exc.read(4096)).get("detail")
                except (ValueError, AttributeError, OSError):
                    detail = None
                return {"ok": False, "error": str(detail or exc)}
            except Exception as exc:
                LOGGER.warning("Saving download failed: %s", exc)
                return {"ok": False, "error": str(exc)}
            finally:
                if pending is not None:
                    try:
                        pending.unlink(missing_ok=True)
                    except OSError:
                        LOGGER.warning("Could not clean up incomplete download.")

    return DesktopBridge()


def _close_tray_window(hwnd: int) -> None:
    if sys.platform == "win32" and hwnd:
        user32 = ctypes.windll.user32
        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.PostMessageW.restype = wintypes.BOOL
        user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)


def _run_tray_loop(
    url: str,
    data_dir: Path,
    icon_path: Path,
    desktop_mode: bool,
    on_primary: Callable[[], None],
    on_open_browser: Callable[[], None],
    on_open_data: Callable[[], None],
    on_request_exit: Callable[[bool], None],
    on_ready: Callable[[int], None] | None = None,
) -> None:
    """Run native Win32 notification-area icon loop on the calling thread."""
    WM_DESTROY = 0x0002
    WM_ENDSESSION = 0x0016
    WM_COMMAND = 0x0111
    WM_NULL = 0x0000
    WM_APP = 0x8000
    WM_TRAY = WM_APP + 1
    WM_LBUTTONUP = 0x0202
    WM_LBUTTONDBLCLK = 0x0203
    WM_RBUTTONUP = 0x0205
    WM_CONTEXTMENU = 0x007B

    NIM_ADD = 0x00000000
    NIM_MODIFY = 0x00000001
    NIM_DELETE = 0x00000002
    NIF_MESSAGE = 0x00000001
    NIF_ICON = 0x00000002
    NIF_TIP = 0x00000004
    NIF_INFO = 0x00000010
    NIIF_INFO = 0x00000001

    IMAGE_ICON = 1
    LR_LOADFROMFILE = 0x0010
    LR_DEFAULTSIZE = 0x0040
    IDI_APPLICATION = 32512

    MF_STRING = 0x0000
    MF_SEPARATOR = 0x0800
    TPM_LEFTALIGN = 0x0000
    TPM_BOTTOMALIGN = 0x0020
    TPM_RIGHTBUTTON = 0x0002

    ID_PRIMARY = 1001
    ID_BROWSER = 1002
    ID_DATA = 1003
    ID_RESTART = 1004
    ID_EXIT = 1005

    WNDPROC = ctypes.WINFUNCTYPE(
        ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
    )

    class WNDCLASSEXW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.UINT),
            ("style", wintypes.UINT),
            ("lpfnWndProc", WNDPROC),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", wintypes.HINSTANCE),
            ("hIcon", wintypes.HICON),
            ("hCursor", wintypes.HANDLE),
            ("hbrBackground", wintypes.HBRUSH),
            ("lpszMenuName", wintypes.LPCWSTR),
            ("lpszClassName", wintypes.LPCWSTR),
            ("hIconSm", wintypes.HICON),
        ]

    class NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("hWnd", wintypes.HWND),
            ("uID", wintypes.UINT),
            ("uFlags", wintypes.UINT),
            ("uCallbackMessage", wintypes.UINT),
            ("hIcon", wintypes.HICON),
            ("szTip", ctypes.c_wchar * 128),
            ("dwState", wintypes.DWORD),
            ("dwStateMask", wintypes.DWORD),
            ("szInfo", ctypes.c_wchar * 256),
            ("uTimeoutOrVersion", wintypes.UINT),
            ("szInfoTitle", ctypes.c_wchar * 64),
            ("dwInfoFlags", wintypes.DWORD),
        ]

    user32 = ctypes.windll.user32
    shell32 = ctypes.windll.shell32
    kernel32 = ctypes.windll.kernel32

    kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel32.GetModuleHandleW.restype = wintypes.HINSTANCE

    user32.RegisterWindowMessageW.argtypes = [wintypes.LPCWSTR]
    user32.RegisterWindowMessageW.restype = wintypes.UINT
    user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
    user32.RegisterClassExW.restype = wintypes.ATOM
    user32.UnregisterClassW.argtypes = [wintypes.LPCWSTR, wintypes.HINSTANCE]
    user32.UnregisterClassW.restype = wintypes.BOOL
    user32.CreateWindowExW.argtypes = [
        wintypes.DWORD,
        wintypes.LPCWSTR,
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.HWND,
        wintypes.HMENU,
        wintypes.HINSTANCE,
        wintypes.LPVOID,
    ]
    user32.CreateWindowExW.restype = wintypes.HWND
    user32.DestroyWindow.argtypes = [wintypes.HWND]
    user32.DestroyWindow.restype = wintypes.BOOL
    user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.DefWindowProcW.restype = ctypes.c_ssize_t
    user32.LoadImageW.argtypes = [
        wintypes.HINSTANCE,
        wintypes.LPCWSTR,
        wintypes.UINT,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.UINT,
    ]
    user32.LoadImageW.restype = wintypes.HANDLE
    user32.LoadIconW.argtypes = [wintypes.HINSTANCE, ctypes.c_void_p]
    user32.LoadIconW.restype = wintypes.HICON
    user32.DestroyIcon.argtypes = [wintypes.HICON]
    user32.DestroyIcon.restype = wintypes.BOOL
    user32.CreatePopupMenu.argtypes = []
    user32.CreatePopupMenu.restype = wintypes.HMENU
    user32.AppendMenuW.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR]
    user32.AppendMenuW.restype = wintypes.BOOL
    user32.SetMenuDefaultItem.argtypes = [wintypes.HMENU, wintypes.UINT, wintypes.UINT]
    user32.SetMenuDefaultItem.restype = wintypes.BOOL
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    user32.GetCursorPos.restype = wintypes.BOOL
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL
    user32.TrackPopupMenu.argtypes = [
        wintypes.HMENU,
        wintypes.UINT,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.HWND,
        ctypes.c_void_p,
    ]
    user32.TrackPopupMenu.restype = wintypes.BOOL
    user32.DestroyMenu.argtypes = [wintypes.HMENU]
    user32.DestroyMenu.restype = wintypes.BOOL
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.PostMessageW.restype = wintypes.BOOL
    user32.PostQuitMessage.argtypes = [ctypes.c_int]
    user32.PostQuitMessage.restype = None
    user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    user32.GetMessageW.restype = wintypes.BOOL
    user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.TranslateMessage.restype = wintypes.BOOL
    user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.DispatchMessageW.restype = ctypes.c_ssize_t

    shell32.Shell_NotifyIconW.argtypes = [wintypes.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
    shell32.Shell_NotifyIconW.restype = wintypes.BOOL

    hinstance = kernel32.GetModuleHandleW(None)
    custom_icon = None
    if icon_path.is_file():
        custom_icon = user32.LoadImageW(
            None, str(icon_path), IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE
        )
    hicon = custom_icon or user32.LoadIconW(None, ctypes.c_void_p(IDI_APPLICATION))

    wm_taskbar_created = user32.RegisterWindowMessageW("TaskbarCreated")
    wm_show_window = user32.RegisterWindowMessageW(SHOW_WINDOW_MSG_NAME)
    wm_tray_balloon = user32.RegisterWindowMessageW(TRAY_BALLOON_MSG_NAME)
    nid = NOTIFYICONDATAW()

    def _add_tray_icon(hwnd: int) -> None:
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = hwnd
        nid.uID = 1
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
        nid.uCallbackMessage = WM_TRAY
        nid.hIcon = hicon
        nid.szTip = "Lede" if desktop_mode else f"Lede ({url.replace('http://', '')})"[:127]
        shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid))

    def _show_balloon(hwnd: int) -> None:
        zh = _prefer_chinese(data_dir)
        info_nid = NOTIFYICONDATAW()
        info_nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        info_nid.hWnd = hwnd
        info_nid.uID = 1
        info_nid.uFlags = NIF_INFO
        info_nid.szInfoTitle = "Lede"
        info_nid.szInfo = (
            "已收起至右下角系统托盘，点击图标恢复窗口，右键可彻底退出。"
            if zh
            else "Lede is still running in the system tray. Click to reopen, or right-click to quit."
        )
        info_nid.dwInfoFlags = NIIF_INFO
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(info_nid))

    def _show_menu(hwnd: int) -> None:
        zh = _prefer_chinese(data_dir)
        menu = user32.CreatePopupMenu()
        if not menu:
            return
        try:
            primary_label = ("显示 Lede" if zh else "Show Lede") if desktop_mode else ("打开 Lede" if zh else "Open Lede")
            user32.AppendMenuW(menu, MF_STRING, ID_PRIMARY, primary_label)
            if desktop_mode:
                user32.AppendMenuW(menu, MF_STRING, ID_BROWSER, "在浏览器中打开" if zh else "Open in browser")
            user32.AppendMenuW(menu, MF_STRING, ID_DATA, "打开数据目录" if zh else "Open data folder")
            user32.AppendMenuW(menu, MF_STRING, ID_RESTART, "重启 Lede" if zh else "Restart Lede")
            user32.AppendMenuW(menu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(menu, MF_STRING, ID_EXIT, "退出" if zh else "Quit")
            user32.SetMenuDefaultItem(menu, ID_PRIMARY, 0)
            pt = wintypes.POINT()
            user32.GetCursorPos(ctypes.byref(pt))
            user32.SetForegroundWindow(hwnd)
            user32.TrackPopupMenu(
                menu, TPM_LEFTALIGN | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, None
            )
            user32.PostMessageW(hwnd, WM_NULL, 0, 0)
        finally:
            user32.DestroyMenu(menu)

    @WNDPROC
    def _wnd_proc(hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        if msg == wm_taskbar_created and wm_taskbar_created != 0:
            _add_tray_icon(hwnd)
            return 0
        if msg == wm_show_window and wm_show_window != 0:
            threading.Thread(target=on_primary, daemon=True).start()
            return 0
        if msg == wm_tray_balloon and wm_tray_balloon != 0:
            _show_balloon(hwnd)
            return 0
        if msg == WM_TRAY:
            event = lparam & 0xFFFF
            if event in (WM_LBUTTONUP, WM_LBUTTONDBLCLK):
                threading.Thread(target=on_primary, daemon=True).start()
            elif event in (WM_RBUTTONUP, WM_CONTEXTMENU):
                _show_menu(hwnd)
            return 0
        if msg == WM_COMMAND:
            cmd = wparam & 0xFFFF
            if cmd == ID_PRIMARY:
                threading.Thread(target=on_primary, daemon=True).start()
            elif cmd == ID_BROWSER:
                on_open_browser()
            elif cmd == ID_DATA:
                on_open_data()
            elif cmd == ID_RESTART:
                on_request_exit(True)
                user32.DestroyWindow(hwnd)
            elif cmd == ID_EXIT:
                on_request_exit(False)
                user32.DestroyWindow(hwnd)
            return 0
        if msg in (WM_CLOSE, WM_ENDSESSION):
            if msg == WM_ENDSESSION:
                on_request_exit(False)
            user32.DestroyWindow(hwnd)
            return 0
        if msg == WM_DESTROY:
            shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
            user32.PostQuitMessage(0)
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    class_name = f"LedeTrayWindow_{os.getpid()}"
    wc = WNDCLASSEXW()
    wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
    wc.lpfnWndProc = _wnd_proc
    wc.hInstance = hinstance
    wc.hIcon = hicon
    wc.lpszClassName = class_name
    user32.RegisterClassExW(ctypes.byref(wc))

    hwnd = user32.CreateWindowExW(
        0, class_name, "Lede", 0, 0, 0, 0, 0, None, None, hinstance, None
    )
    try:
        _add_tray_icon(hwnd)
        if on_ready is not None:
            on_ready(int(hwnd or 0))
        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))
    finally:
        shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
        user32.UnregisterClassW(class_name, hinstance)
        if custom_icon:
            user32.DestroyIcon(custom_icon)


def _run_desktop_window(
    url: str,
    port: int,
    state_dir: Path,
    data_dir: Path,
    icon_path: Path,
    *,
    verify_ui: bool = False,
) -> bool:
    import webview

    if isinstance(getattr(webview, "settings", None), dict):
        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True

    window_holder: list[object | None] = [None]
    bridge = _make_desktop_bridge(port=port, get_window=lambda: window_holder[0], webview_mod=webview)
    allow_close = threading.Event()
    restart_requested = [False]
    tray_hwnd_holder = [0]

    window = webview.create_window(
        "Lede",
        _ui_url(url),
        js_api=bridge,
        width=1360,
        height=860,
        min_size=(960, 620),
        background_color="#F8F7F2",
        text_select=True,
    )
    window_holder[0] = window

    def _show_window() -> None:
        try:
            try:
                window.restore()
            except Exception:
                pass
            window.show()
        except Exception:
            LOGGER.debug("Failed to raise desktop window", exc_info=True)

    def _on_closing() -> bool:
        if allow_close.is_set():
            return True
        # Defer hide slightly past WinForms FormClosing cancellation so taskbar icon hides cleanly.
        threading.Timer(0.02, lambda: window.hide()).start()
        if sys.platform == "win32" and tray_hwnd_holder[0] and _consume_first_tray_hint():
            user32 = ctypes.windll.user32
            user32.RegisterWindowMessageW.argtypes = [wintypes.LPCWSTR]
            user32.RegisterWindowMessageW.restype = wintypes.UINT
            user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
            user32.PostMessageW.restype = wintypes.BOOL
            balloon_msg = user32.RegisterWindowMessageW(TRAY_BALLOON_MSG_NAME)
            user32.PostMessageW(tray_hwnd_holder[0], balloon_msg, 0, 0)
        return False

    def _request_exit(restart: bool) -> None:
        if restart:
            restart_requested[0] = True
        allow_close.set()
        try:
            window.destroy()
        except Exception:
            pass

    tray_thread = None
    if sys.platform == "win32":
        window.events.closing += _on_closing

        def _on_tray_ready(hwnd: int) -> None:
            tray_hwnd_holder[0] = hwnd
            _write_runtime(state_dir, url, port, data_dir, tray_hwnd=hwnd, mode="desktop")

        tray_thread = threading.Thread(
            target=_run_tray_loop,
            kwargs={
                "url": url,
                "data_dir": data_dir,
                "icon_path": icon_path,
                "desktop_mode": True,
                "on_primary": _show_window,
                "on_open_browser": lambda: webbrowser.open(_ui_url(url)),
                "on_open_data": lambda: open_directory(data_dir),
                "on_request_exit": _request_exit,
                "on_ready": _on_tray_ready,
            },
            name="lede-tray",
            daemon=True,
        )
        tray_thread.start()

    storage_dir = state_dir / "webview"
    storage_dir.mkdir(parents=True, exist_ok=True)
    start_kwargs: dict = {
        "private_mode": verify_ui,
        "storage_path": str(storage_dir),
    }
    if icon_path.is_file():
        start_kwargs["icon"] = str(icon_path)
    if sys.platform == "win32":
        start_kwargs["gui"] = "edgechromium"
    elif sys.platform == "darwin":
        start_kwargs["gui"] = "cocoa"

    ui_ready = threading.Event()

    def _verify_and_close() -> None:
        try:
            deadline = time.monotonic() + 40
            while time.monotonic() < deadline:
                if window.evaluate_js(
                    "!!(document.querySelector('#root button') && "
                    "window.pywebview?.api?.save_download && window.pywebview?.api?.open_external)"
                ):
                    ui_ready.set()
                    break
                time.sleep(0.2)
        finally:
            allow_close.set()
            window.destroy()

    if verify_ui:
        start_kwargs["func"] = _verify_and_close
    try:
        webview.start(**start_kwargs)
        if verify_ui and not ui_ready.is_set():
            raise RuntimeError("The reader or the native file bridge did not load.")
    finally:
        if tray_hwnd_holder[0]:
            _close_tray_window(tray_hwnd_holder[0])
        if tray_thread is not None:
            tray_thread.join(timeout=3.0)

    return restart_requested[0]


def _run_smoke_test(
    allow_missing_model: bool,
    allow_no_webview: bool,
    report_path: Path | None = None,
    verify_ui: bool = False,
) -> int:
    import onnxruntime  # noqa: F401
    import pypdfium2  # noqa: F401

    webview_version = ""
    try:
        import webview

        webview_version = str(getattr(webview, "__version__", "installed"))
        # Guard against exposing Window or native CLR objects on js_api (freezes pywebview parse_api_js).
        sample_bridge = _make_desktop_bridge(8421, lambda: object(), webview)
        public_attrs = sorted(name for name in dir(sample_bridge) if not name.startswith("_"))
        assert public_attrs == ["open_external", "save_download"], f"Unexpected bridge attrs: {public_attrs}"
    except ImportError:
        if not allow_no_webview:
            raise

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((HOST, 0))
        port = int(sock.getsockname()[1])

    os.environ["LEDE_HOST"] = HOST
    os.environ["LEDE_PORT"] = str(port)
    cfg = load_config()
    app = create_app(cfg, frontend_dist=FRONTEND_DIST_DIR)
    uv_cfg = uvicorn.Config(app, host=HOST, port=port, log_config=None, access_log=False)
    server = uvicorn.Server(uv_cfg)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    url = f"http://{HOST}:{port}"
    try:
        if not _wait_for_server(url, thread, timeout=30.0):
            raise RuntimeError("Server failed to start during smoke test.")
        health = _http_get_json(f"{url}/api/health", timeout=3.0)
        assert health and health.get("ok") is True, f"Unexpected health response: {health}"
        settings_res = _http_get_json(f"{url}/api/settings", timeout=3.0)
        assert settings_res and settings_res.get("app_version"), "Missing app_version in settings"
        if os.environ.get("LEDE_SMOKE_VAULT") == "1":
            from uuid import uuid4
            from lede.services.github_store import credentials

            device, value = uuid4().hex, uuid4().hex
            try:
                credentials(device, "save", value)
                assert credentials(device, "read") == value, "Credential store round trip failed"
            finally:
                credentials(device, "delete")
            assert not credentials(device, "read"), "Credential cleanup failed"
        model_status = _http_get_json(f"{url}/api/model/status", timeout=5.0)
        assert model_status, "Missing model status response"
        if not allow_missing_model and model_status.get("state") != "ready":
            raise RuntimeError(f"Bundled model is not ready: {model_status}")
        with urllib.request.urlopen(_ui_url(url), timeout=3.0) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            assert resp.status == 200 and '<div id="root">' in body, "Frontend index.html missing"
            assert resp.headers.get("Cache-Control") == "no-store", "Frontend entry page may be cached across upgrades"
        if verify_ui:
            from lede.config import SAMPLE_DIR
            from lede.services.layout_detector import LayoutDetector

            # Exercise both native libraries, not just their Python wrappers.
            with pypdfium2.PdfDocument(SAMPLE_DIR / "source.pdf") as pdf:
                page = pdf[0]
                bitmap = page.render(scale=1.25)
                regions = LayoutDetector().detect(bitmap.to_pil(), Path(model_status["path"]))
                if not regions:
                    raise RuntimeError("No text regions detected on the sample PDF.")
            _run_desktop_window(url, port, cfg.data_dir.parent, cfg.data_dir, Path(), verify_ui=True)
        report = json.dumps(
            {
                "ok": True,
                "ui_verified": verify_ui,
                "version": health.get("version"),
                "webview": webview_version or "skipped",
                "model_state": model_status.get("state"),
                "model_path": model_status.get("path"),
                "data_dir": str(cfg.data_dir),
            },
            ensure_ascii=False,
        )
        if report_path is not None:
            report_path.parent.mkdir(parents=True, exist_ok=True)
            report_path.write_text(report, encoding="utf-8")
        if sys.stdout is not None:
            print(report)
        return 0
    finally:
        server.should_exit = True
        thread.join(timeout=8.0)


def main() -> int:
    multiprocessing.freeze_support()
    parser = argparse.ArgumentParser(description="Lede local desktop launcher.")
    parser.add_argument("--browser", action="store_true", help="Run in browser mode instead of desktop window.")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open browser in --browser mode.")
    parser.add_argument("--smoke-test", action="store_true", help="Verify startup and exit.")
    parser.add_argument(
        "--allow-missing-model",
        action="store_true",
        help="Allow missing layout model during --smoke-test.",
    )
    parser.add_argument(
        "--allow-no-webview",
        action="store_true",
        help="Allow missing pywebview during source-mode --smoke-test.",
    )
    parser.add_argument(
        "--smoke-report",
        type=Path,
        default=None,
        help="Optional JSON file path capturing --smoke-test output.",
    )
    parser.add_argument("--smoke-webview", action="store_true", help="Exercise native window during smoke test.")
    args = parser.parse_args([a for a in sys.argv[1:] if not a.startswith("-psn_")])

    _ensure_stdio()
    if args.smoke_test:
        try:
            return _run_smoke_test(
                allow_missing_model=args.allow_missing_model,
                allow_no_webview=args.allow_no_webview,
                report_path=args.smoke_report,
                verify_ui=args.smoke_webview,
            )
        except Exception as exc:
            err_payload = json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False)
            if args.smoke_report is not None:
                args.smoke_report.parent.mkdir(parents=True, exist_ok=True)
                args.smoke_report.write_text(err_payload, encoding="utf-8")
            if sys.stderr is not None:
                print(err_payload, file=sys.stderr)
            return 1

    state_dir = get_state_dir()
    log_path = _configure_logging(state_dir)

    state_hash = hashlib.sha256(str(state_dir).lower().encode("utf-8")).hexdigest()[:12]
    instance_mutex = 0
    installer_mutex = 0
    mac_lock = None
    if sys.platform == "darwin":
        import fcntl

        mac_lock = (state_dir / "instance.lock").open("a")
        try:
            fcntl.flock(mac_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            mac_lock.close()
            _activate_running_instance(state_dir)
            return 0
    if sys.platform == "win32":
        instance_mutex, exists = _acquire_mutex(f"Local\\LedePaperReader_{state_hash}")
        if exists:
            if _activate_running_instance(state_dir):
                _release_mutex(instance_mutex)
                return 0
            for _ in range(15):
                time.sleep(0.2)
                if _activate_running_instance(state_dir):
                    _release_mutex(instance_mutex)
                    return 0
        if not is_portable():
            installer_mutex, _ = _acquire_mutex("Local\\LedePaperReaderInstalled")

    preferred_port = int(os.getenv("LEDE_PORT", "8421"))
    port = _pick_free_port(preferred_port)
    os.environ["LEDE_HOST"] = HOST
    os.environ["LEDE_PORT"] = str(port)
    url = f"http://{HOST}:{port}"

    restart_requested = False
    server = None
    thread = None
    try:
        cfg = load_config()
        cfg.ensure_dirs()
        LOGGER.info("Starting Lede on %s (data_dir=%s, source=%s)", url, cfg.data_dir, cfg.data_dir_source)
        app = create_app(cfg, frontend_dist=FRONTEND_DIST_DIR)
        uv_cfg = uvicorn.Config(app, host=HOST, port=port, log_config=None, access_log=False)
        server = uvicorn.Server(uv_cfg)
        thread = threading.Thread(target=server.run, name="lede-http", daemon=True)
        thread.start()

        if not _wait_for_server(url, thread, timeout=30.0):
            raise RuntimeError(f"Server failed to become ready within 30s. Log: {log_path}")

        icon_path = get_bundle_root() / "assets" / "lede.ico"
        use_browser = args.browser

        if not use_browser:
            _write_runtime(state_dir, url, port, cfg.data_dir, mode="desktop")
            try:
                restart_requested = _run_desktop_window(
                    url=url,
                    port=port,
                    state_dir=state_dir,
                    data_dir=cfg.data_dir,
                    icon_path=icon_path,
                )
            except Exception as exc:
                if sys.platform == "darwin":
                    # Without a tray, falling back silently would leave an orphaned server.
                    raise
                LOGGER.exception("Desktop WebView failed; falling back to browser mode: %s", exc)
                use_browser = True

        if use_browser:
            _write_runtime(state_dir, url, port, cfg.data_dir, mode="browser")
            if not args.no_browser:
                webbrowser.open(_ui_url(url))
            if sys.platform == "win32":
                browser_restart = [False]

                def _browser_exit(restart: bool) -> None:
                    browser_restart[0] = restart

                _run_tray_loop(
                    url=url,
                    data_dir=cfg.data_dir,
                    icon_path=icon_path,
                    desktop_mode=False,
                    on_primary=lambda: webbrowser.open(_ui_url(url)),
                    on_open_browser=lambda: webbrowser.open(_ui_url(url)),
                    on_open_data=lambda: open_directory(cfg.data_dir),
                    on_request_exit=_browser_exit,
                )
                restart_requested = browser_restart[0]
            else:
                thread.join()
    except Exception as exc:
        LOGGER.exception("Fatal error starting Lede")
        _show_error_box(
            "Lede 启动失败 / Startup Error",
            f"无法启动 Lede：{exc}\n\n日志文件：{log_path}",
        )
        return 1
    finally:
        if server is not None:
            server.should_exit = True
        if thread is not None:
            thread.join(timeout=6.0)
        try:
            _runtime_file(state_dir).unlink(missing_ok=True)
        except OSError:
            pass
        if mac_lock is not None:
            mac_lock.close()
        _release_mutex(installer_mutex)
        _release_mutex(instance_mutex)

    if restart_requested:
        cmd = [sys.executable] if is_frozen() else [sys.executable, str(Path(__file__).resolve())]
        if args.browser:
            cmd.append("--browser")
        subprocess.Popen(cmd, close_fds=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
