from fastapi.testclient import TestClient

from resonant_voice.page import create_page

H = {"x-resonant-voice": "page"}


def test_page_connects_and_disconnects(page, parts):
    assert "Connect a machine" in page.get("/").text
    r = page.post("/connect", json={"name": "VPS"}, headers=H).json()
    assert r["link"].startswith("https://pc.example.ts.net:8443/connect/")
    code = r["link"].rsplit("/", 1)[1]
    key, secret = parts.keys.trade(code)
    machines = page.get("/state").json()["machines"]
    assert [m["name"] for m in machines] == ["VPS"]
    assert page.post("/disconnect", json={"id": key.id}, headers=H).json()["ok"]
    assert parts.keys.check(secret) is None


def test_pause_and_resume(page, parts):
    parts.keeper.warm()
    assert page.post("/pause", headers=H).json()["paused"]
    assert all(m["where"] == "off" for m in page.get("/state").json()["models"])
    assert page.post("/resume", headers=H).json() == {"paused": False, "problems": []}


def test_only_this_machine_and_only_the_page(parts):
    app = create_page(parts.config, parts.keys, parts.keeper)
    with TestClient(app, base_url="http://valevault.example.ts.net") as other_host:
        assert other_host.get("/state").status_code == 403
    with TestClient(app, base_url="http://localhost:7871") as local:
        assert local.post("/pause").status_code == 403, "a change needs the page's own header"
        assert not parts.keeper.paused
