"""Computer checks: memory, disk, processor, graphics card. Standard library only."""

from __future__ import annotations

import ctypes
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any


def memory() -> dict[str, float]:
    """Total and available memory in GB."""
    try:
        if sys.platform.startswith("linux"):
            info = {}
            for line in Path("/proc/meminfo").read_text().splitlines():
                k, v = line.split(":", 1)
                info[k] = int(v.strip().split()[0]) * 1024
            return {"total_gb": round(info["MemTotal"] / 2**30, 1),
                    "available_gb": round(info.get("MemAvailable", info["MemFree"]) / 2**30, 1)}
        if sys.platform == "win32":
            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                            ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                            ("sullAvailExtendedVirtual", ctypes.c_ulonglong)]

            ms = MS()
            ms.dwLength = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms))  # type: ignore[attr-defined]
            return {"total_gb": round(ms.ullTotalPhys / 2**30, 1), "available_gb": round(ms.ullAvailPhys / 2**30, 1)}
        if sys.platform == "darwin":
            total = int(subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, timeout=5).stdout)
            vm = subprocess.run(["vm_stat"], capture_output=True, timeout=5).stdout.decode()
            page = 4096
            free = 0
            for line in vm.splitlines():
                if line.startswith(("Pages free", "Pages inactive", "Pages speculative")):
                    free += int(line.split(":")[1].strip().rstrip("."))
            return {"total_gb": round(total / 2**30, 1), "available_gb": round(free * page / 2**30, 1)}
    except Exception:
        pass
    return {"total_gb": 0.0, "available_gb": 0.0}


def disk(path: Path) -> dict[str, float]:
    u = shutil.disk_usage(path)
    return {"total_gb": round(u.total / 2**30, 1), "free_gb": round(u.free / 2**30, 1), "free_bytes": u.free}


def peak_rss_mb() -> float | None:
    try:
        import resource

        r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return round(r / 1024 if sys.platform != "darwin" else r / 2**20, 1)
    except Exception:
        return None


def gpu() -> dict[str, Any]:
    try:
        import ctranslate2

        n = ctranslate2.get_cuda_device_count()
    except Exception:
        n = 0
    return {"cuda_devices": n, "usable": n > 0}


def cpu() -> dict[str, Any]:
    return {"name": platform.processor() or platform.machine(), "threads": os.cpu_count() or 0,
            "os": f"{platform.system()} {platform.release()}", "python": platform.python_version()}


def folder_size(p: Path) -> int:
    total = 0
    if not p.exists():
        return 0
    for root, _dirs, files in os.walk(p):
        for f in files:
            try:
                total += (Path(root) / f).stat().st_size
            except OSError:
                pass
    return total
