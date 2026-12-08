#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
if [[ "${1:-}" == "--rollback" ]]; then
  exec /usr/bin/python3 -B - <<'ROLLBACK'
import json, os, signal, shutil, stat, subprocess, time
from pathlib import Path
source = Path.cwd().resolve()
link = Path.home() / ".gemini/config/plugins/antigravity-next-prompt"
cache = Path.home() / "Library/Caches/antigravity-next-prompt"
if not os.path.lexists(link) and not os.path.lexists(cache):
    print("插件已移除。")
    raise SystemExit(0)
if os.path.lexists(link) and (not link.is_symlink() or link.resolve() != source):
    raise SystemExit("安装位置指向其他项目，已停止")
if os.path.lexists(cache):
    st = cache.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise SystemExit("运行目录身份异常，已停止")
def output(*args):
    return subprocess.run(args, capture_output=True, text=True).stdout.strip()
def live_app():
    return bool(output("/usr/bin/pgrep", "-x", "Antigravity"))
def agy_path():
    dirs = [Path.home() / ".local/bin", *map(Path, os.get_exec_path()), Path("/opt/homebrew/bin"), Path("/usr/local/bin")]
    if cache.is_dir() and (cache / "agy").is_symlink():
        dirs.append(cache)
    for directory in dirs:
        exe = directory / "agy"
        if directory.is_absolute() and exe.is_file() and os.access(exe, os.X_OK):
            return exe
    return None
agy = agy_path()
if not agy:
    raise SystemExit("Install agy to remove the registered plugin and retry rollback.")
restart = live_app()
if restart:
    record = cache / "instance.json"
    info = json.loads(record.read_text()) if record.is_file() and not record.is_symlink() else {}
    pid = str(info.get("pid", ""))
    app = "/Applications/Antigravity.app/Contents/MacOS/Antigravity"
    if (not pid.isdigit() or output("/bin/ps", "-p", pid, "-o", "comm=") != app
            or output("/bin/ps", "-p", pid, "-o", "lstart=") != info.get("stamp")
            or "--remote-debugging-port=0" not in output("/bin/ps", "-ww", "-p", pid, "-o", "command=").split()):
        raise SystemExit("当前桌面不属于本插件的调试实例。请正常退出后再次运行回滚命令。")
    subprocess.run(["/usr/bin/osascript", "-e", 'tell application id "com.google.antigravity" to quit'], check=True)
    for _ in range(60):
        if not live_app():
            break
        time.sleep(0.25)
    if live_app():
        raise SystemExit("请完成桌面退出提示，再运行同一条回滚命令")
if link.is_symlink():
    link.unlink()
subprocess.run([agy, "plugin", "uninstall", link.name], check=True)
def private_process(pid):
    cwd = output("/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn").splitlines()
    directory = next((Path(row[1:]).resolve() for row in cwd if row.startswith("n")), None)
    exe = output("/bin/ps", "-p", str(pid), "-o", "comm=")
    argv = output("/bin/ps", "-ww", "-p", str(pid), "-o", "command=")
    if directory == (source / "sidecars/predictor") and Path(exe).name == "node":
        return "main.mjs" in argv.split() or str(source / "sidecars/predictor/main.mjs") in argv.split()
    return directory == cache / "runner/work" and Path(exe).resolve() == agy.resolve() and "acp" in argv.split()
def owned():
    rows = output("/usr/bin/pgrep", "-u", str(os.getuid()), "-x", "node|agy").splitlines()
    return [int(row) for row in rows if row.isdigit() and private_process(int(row))]
for sig in (signal.SIGTERM, signal.SIGKILL):
    for pid in owned():
        if private_process(pid):
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
    time.sleep(0.3)
if owned():
    raise SystemExit("插件进程仍在退出，请稍后重复本命令")
if cache.exists():
    shutil.rmtree(cache)
if restart:
    subprocess.run(["/usr/bin/open", "-a", "/Applications/Antigravity.app"], check=True)
ROLLBACK
fi
if [[ "${1:-}" == "--validation-info" ]]; then
  exec /bin/bash ./scripts/node.sh ./sidecars/predictor/main.mjs --validation-info
fi
if [[ "${1:-}" == "--provide-keys" ]]; then
  # macOS 在传递密钥之前直接向内核核对 Unix socket 对端 PID。
  exec /usr/bin/python3 -B - <<'PY'
import os, json, socket, stat, struct, subprocess
from pathlib import Path
root = Path.home() / "Library/Caches/antigravity-next-prompt"
def check(path, kind):
    info = path.lstat()
    if not kind(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise SystemExit("私有端点身份无效")
def record(name):
    check(root/name, stat.S_ISREG)
    return json.loads((root/name).read_text())
check(root, stat.S_ISDIR)
instance, peer = record("instance.json"), record("peer.json")
if not instance["eligible"] or peer["generation"] != instance["generation"]:
    raise SystemExit("本次实例不能交接备用 Key")
check(root/"keys.sock", stat.S_ISSOCK)
with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
    client.settimeout(2)
    client.connect(str(root/"keys.sock"))
    pid = struct.unpack("i",client.getsockopt(0,2,4))[0]
    stamp = subprocess.check_output(["/bin/ps","-p",str(pid),"-o","lstart="],text=True,env={"PATH":"/usr/bin:/bin"}).strip()
    if pid != peer["pid"] or stamp != peer["stamp"]:
        raise SystemExit("对端已更换")
    keys = {k:os.environ[k] for k in ("NEXT_PROMPT_OPENAI_KEY","NEXT_PROMPT_GEMINI_KEY") if os.environ.get(k)}
    if not keys:
        raise SystemExit("请在短命 shell 中临时提供专用 Key")
    client.sendall((json.dumps(dict(generation=instance["generation"],keys=keys))+"\n").encode())
    if client.recv(16).strip() != b"ok":
        raise SystemExit("交接被拒绝")
PY
fi
exec /bin/bash ./scripts/node.sh ./sidecars/predictor/config.mjs
