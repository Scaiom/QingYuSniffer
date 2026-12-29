"""Build clean Chrome extension deliverables (.crx, unpacked folder, and .zip)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import zipfile

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DIST_DIR = os.path.join(ROOT_DIR, "dist")
INCLUDE_PATHS = ("manifest.json", "icons", "src")


def find_chromium() -> str:
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Google\Chrome\Application\chrome.exe"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for p in candidates:
        if p and os.path.isfile(p):
            return p
    for cmd in ("chrome", "msedge"):
        found = shutil.which(cmd)
        if found:
            return found
    return ""


def build_clean_unpacked(stage_dir: str) -> None:
    shutil.rmtree(stage_dir, ignore_errors=True)
    os.makedirs(stage_dir, exist_ok=True)

    for rel in INCLUDE_PATHS:
        src = os.path.join(ROOT_DIR, rel)
        dst = os.path.join(stage_dir, rel)
        if os.path.isdir(src):
            shutil.copytree(src, dst, dirs_exist_ok=True)
        elif os.path.isfile(src):
            shutil.copy2(src, dst)
        else:
            raise FileNotFoundError(f"Missing required extension path: {src}")


def build_zip(stage_dir: str, zip_path: str) -> None:
    if os.path.isfile(zip_path):
        os.remove(zip_path)
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for base, _, files in os.walk(stage_dir):
            for fname in sorted(files):
                full = os.path.join(base, fname)
                arc = os.path.relpath(full, stage_dir).replace("\\", "/")
                zf.write(full, arc)


def build_crx(chromium_exe: str, stage_dir: str, crx_out: str, pem_out: str) -> bool:
    if not chromium_exe:
        return False

    # Chromium writes <stage_dir>.crx and <stage_dir>.pem next to stage_dir
    generated_crx = stage_dir + ".crx"
    generated_pem = stage_dir + ".pem"
    for p in (generated_crx, generated_pem):
        if os.path.isfile(p):
            os.remove(p)

    cmd = [chromium_exe, f"--pack-extension={stage_dir}"]
    if os.path.isfile(pem_out):
        cmd.append(f"--pack-extension-key={pem_out}")

    subprocess.run(cmd, check=False, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)

    if os.path.isfile(generated_crx):
        if os.path.isfile(crx_out):
            os.remove(crx_out)
        shutil.move(generated_crx, crx_out)
        if os.path.isfile(generated_pem) and not os.path.isfile(pem_out):
            shutil.move(generated_pem, pem_out)
        elif os.path.isfile(generated_pem):
            os.remove(generated_pem)
        return True
    return False


def main() -> None:
    with open(os.path.join(ROOT_DIR, "manifest.json"), "r", encoding="utf-8") as f:
        manifest = json.load(f)
    version = str(manifest.get("version") or "1.0.0")

    os.makedirs(DIST_DIR, exist_ok=True)
    # Clean stale older version archives in dist/ so only the latest release stays
    for fname in os.listdir(DIST_DIR):
        if fname.startswith("轻羽嗅探-v") and fname.endswith((".crx", ".zip")):
            try:
                os.remove(os.path.join(DIST_DIR, fname))
            except OSError:
                pass

    stage_dir = os.path.join(DIST_DIR, "轻羽嗅探-chrome插件")
    zip_path = os.path.join(DIST_DIR, f"轻羽嗅探-v{version}.zip")
    crx_path = os.path.join(DIST_DIR, f"轻羽嗅探-v{version}.crx")
    pem_path = os.path.join(DIST_DIR, "轻羽嗅探-私钥勿删.pem")

    build_clean_unpacked(stage_dir)
    build_zip(stage_dir, zip_path)

    chromium = find_chromium()
    crx_ok = build_crx(chromium, stage_dir, crx_path, pem_path)

    print(f"UNPACKED: {stage_dir}")
    print(f"ZIP:      {zip_path} ({os.path.getsize(zip_path)} bytes)")
    if crx_ok:
        # Verify CRX3 magic header ("Cr24" + version 3)
        with open(crx_path, "rb") as f:
            magic = f.read(8)
        print(f"CRX:      {crx_path} ({os.path.getsize(crx_path)} bytes, header={magic!r}, packer={chromium})")
        print(f"PEM:      {pem_path}")
    else:
        print(f"CRX:      FAILED (chromium={chromium!r})", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
