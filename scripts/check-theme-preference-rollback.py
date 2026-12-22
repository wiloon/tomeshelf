"""Exercise the settings contract across actual server binary restarts.

Run from the repository root with python3. The old source is from the pinned
revision, and both binaries embed the same browser build (unchanged by #333).
"""
import contextlib
import json
import pathlib
import subprocess
import tempfile
import urllib.request

BASE = "36dbb0e57f36d8720a6eaa34f736523f15fb3cac"
ROOT = pathlib.Path(__file__).resolve().parents[1]


@contextlib.contextmanager
def server(binary, data):
    with subprocess.Popen(
        [str(binary), "-addr", "127.0.0.1:0", "-data", str(data)],
        stderr=subprocess.PIPE, text=True,
    ) as process:
        try:
            for line in process.stderr:
                entry = json.loads(line)
                if entry.get("msg") == "listening":
                    yield "http://" + entry["addr"]
                    return
                print(line.rstrip())
            raise RuntimeError("server exited before listening")
        finally:
            process.terminate()
            process.wait(timeout=15)


def request(url, method, path, expected, cookie=None, payload=None):
    headers = {"Content-Type": "application/json"}
    if cookie:
        headers["Cookie"] = cookie
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url + path, data, headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as response:
        assert response.status == expected, (method, path, response.status)
        if method == "GET":
            return json.load(response)
        return response.headers.get("Set-Cookie")


def verify(old, new, data):
    saved = dict(fontSize=26, lineHeight=1.4, width=32, theme="dark",
                 layout="scroll", wheelTurnsPages=False, font="charter",
                 repeatedLines=3, spread="two")
    path = "/api/settings"
    opted_in = path + "?themePreference=1"

    def get(url, expected, target=opted_in):
        actual = request(url, "GET", target, 200, cookie)
        assert actual == expected, (actual, expected)

    def put(url, settings):
        request(url, "PUT", path, 204, cookie, settings)

    with server(old, data) as url:
        cookie = request(url, "POST", "/api/setup", 201,
                         payload=dict(username="admin", password="test-password")).split(";")[0]
        put(url, saved)
        get(url, saved, path)
    with server(new, data) as url:
        get(url, dict(saved, themePreference="explicit"))
        put(url, dict(saved, themePreference="system"))
    with server(old, data) as url:
        get(url, saved, path)
    with server(new, data) as url:
        get(url, dict(saved, themePreference="system"))

    for theme in ("dark", "sepia"):
        with server(new, data) as url:
            put(url, dict(saved, themePreference="system"))
        with server(old, data) as url:
            get(url, saved, path)
            saved = dict(saved, theme=theme)
            put(url, saved)
            get(url, saved, path)
        with server(new, data) as url:
            get(url, dict(saved, themePreference="explicit"))
    print("PASS: populated migration, read-only rollback, unchanged and changed theme saves")


def main():
    import shutil

    subprocess.run(["task", "build"], cwd=ROOT, check=True)
    with tempfile.TemporaryDirectory() as temp:
        temp = pathlib.Path(temp)
        source = temp / "old"
        source.mkdir()
        archive = temp / "old.tar"
        subprocess.run(["git", "archive", "--output", str(archive), BASE],
                       cwd=ROOT, check=True)
        subprocess.run(["tar", "-xf", str(archive), "-C", str(source)], check=True)
        shutil.copytree(ROOT / "web/dist", source / "web/dist")
        old = temp / "old-server"
        subprocess.run(["go", "build", "-buildvcs=false", "-o", str(old), "./cmd/tomeshelf"],
                       cwd=source, check=True)
        print("Previous revision:", BASE)
        verify(old, ROOT / "bin/tomeshelf", temp / "data")


if __name__ == "__main__":
    main()
