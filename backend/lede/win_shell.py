from __future__ import annotations

import os
import subprocess
import sys
import threading
from pathlib import Path


def open_directory(path: Path) -> None:
    """Open an existing local directory in the platform file manager."""
    resolved = path.resolve()
    if not resolved.is_dir():
        raise FileNotFoundError(f"Directory does not exist: {resolved}")
    if sys.platform == "win32":
        os.startfile(str(resolved))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(resolved)])
    else:
        subprocess.Popen(["xdg-open", str(resolved)])


def pick_directory(title: str, initial_dir: Path | None = None) -> str | None:
    """Open the desktop folder picker. Cancellation leaves the current path intact."""
    if sys.platform == "darwin":
        import webview

        if not webview.windows:
            raise RuntimeError("Open Lede in its desktop window to choose a directory.")
        selected = webview.windows[0].create_file_dialog(
            webview.FileDialog.FOLDER, directory=str(initial_dir or Path.home()), allow_multiple=False,
        )
        if not selected:
            return None
        return str(selected[0] if isinstance(selected, (list, tuple)) else selected)
    if sys.platform != "win32":
        raise NotImplementedError("Folder picker dialog is only supported on Windows and macOS.")

    result: list[str | None] = [None]
    error: list[BaseException | None] = [None]

    def _run() -> None:
        import ctypes
        from ctypes import wintypes

        BIF_RETURNONLYFSDIRS = 0x00000001
        BIF_EDITBOX = 0x00000010
        BIF_NEWDIALOGSTYLE = 0x00000040
        BFFM_INITIALIZED = 1
        BFFM_SETSELECTIONW = 0x0467

        CALLBACK = ctypes.WINFUNCTYPE(
            ctypes.c_int, wintypes.HWND, wintypes.UINT, wintypes.LPARAM, wintypes.LPARAM
        )

        class BROWSEINFOW(ctypes.Structure):
            _fields_ = [
                ("hwndOwner", wintypes.HWND),
                ("pidlRoot", ctypes.c_void_p),
                ("pszDisplayName", wintypes.LPWSTR),
                ("lpszTitle", wintypes.LPCWSTR),
                ("ulFlags", wintypes.UINT),
                ("lpfn", ctypes.c_void_p),
                ("lParam", wintypes.LPARAM),
                ("iImage", ctypes.c_int),
            ]

        ole32 = ctypes.windll.ole32
        shell32 = ctypes.windll.shell32
        user32 = ctypes.windll.user32

        ole32.OleInitialize.argtypes = [ctypes.c_void_p]
        ole32.OleInitialize.restype = ctypes.c_long
        ole32.OleUninitialize.argtypes = []
        ole32.OleUninitialize.restype = None
        ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
        ole32.CoTaskMemFree.restype = None

        shell32.SHBrowseForFolderW.argtypes = [ctypes.POINTER(BROWSEINFOW)]
        shell32.SHBrowseForFolderW.restype = ctypes.c_void_p
        shell32.SHGetPathFromIDListW.argtypes = [ctypes.c_void_p, wintypes.LPWSTR]
        shell32.SHGetPathFromIDListW.restype = wintypes.BOOL

        user32.SendMessageW.argtypes = [
            wintypes.HWND,
            wintypes.UINT,
            wintypes.WPARAM,
            wintypes.LPARAM,
        ]
        user32.SendMessageW.restype = ctypes.c_ssize_t
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        user32.SetForegroundWindow.restype = wintypes.BOOL

        initial_buf = (
            ctypes.create_unicode_buffer(str(initial_dir.resolve()))
            if initial_dir and initial_dir.exists()
            else None
        )

        @CALLBACK
        def _on_browse_event(hwnd: int, msg: int, _lparam: int, lpdata: int) -> int:
            if msg == BFFM_INITIALIZED:
                if lpdata:
                    user32.SendMessageW(hwnd, BFFM_SETSELECTIONW, 1, lpdata)
                user32.SetForegroundWindow(hwnd)
            return 0

        init_hr = ole32.OleInitialize(None)
        pidl = None
        try:
            display_buf = ctypes.create_unicode_buffer(32768)
            info = BROWSEINFOW()
            info.hwndOwner = None
            info.pidlRoot = None
            info.pszDisplayName = ctypes.cast(display_buf, wintypes.LPWSTR)
            info.lpszTitle = title
            info.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_EDITBOX
            info.lpfn = ctypes.cast(_on_browse_event, ctypes.c_void_p)
            info.lParam = ctypes.addressof(initial_buf) if initial_buf is not None else 0
            info.iImage = 0

            pidl = shell32.SHBrowseForFolderW(ctypes.byref(info))
            if pidl:
                path_buf = ctypes.create_unicode_buffer(32768)
                if shell32.SHGetPathFromIDListW(pidl, path_buf):
                    chosen = path_buf.value.strip()
                    if chosen:
                        result[0] = chosen
        except BaseException as exc:  # pragma: no cover - OS dialog failure
            error[0] = exc
        finally:
            if pidl:
                ole32.CoTaskMemFree(pidl)
            if init_hr in (0, 1):  # S_OK or S_FALSE
                ole32.OleUninitialize()

    thread = threading.Thread(target=_run, name="lede-folder-picker", daemon=True)
    thread.start()
    thread.join()
    if error[0] is not None:
        raise error[0]
    return result[0]
