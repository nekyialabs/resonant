import logging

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


def test_state_has_what_the_dashboard_shows(page, parts):
    parts.keeper.warm()
    s = page.get("/state").json()
    assert s["name"] == "pc" and s["paused"] is False and s["queue"] == {"waiting": 0, "busy": False}
    assert [m["job"] for m in s["models"]] == ["words", "sounds", "tone", "voice"]
    assert s["rotate_days"] == 90 and 0 in s["rotate_choices"]
    assert s["day"]["requests"] == 0 and s["machines"] == [] and s["voices"] == []


def test_machines_rotate_rename_revoke(page, parts):
    code, _ = parts.keys.make_link_code("VPS")
    key, secret = parts.keys.trade(code)
    assert page.post("/rotate", json={"id": key.id}, headers=H).json()["ok"]
    m = page.get("/state").json()["machines"][0]
    assert m["rotate_waiting"] and m["rotate_asked_at"] and not m["new_key_out"]
    parts.keys.rotate(parts.keys.get(key.id))
    assert page.get("/state").json()["machines"][0]["new_key_out"]
    assert page.post("/rename", json={"id": key.id, "name": "Home server"}, headers=H).json()["ok"]
    assert page.post("/settings", json={"rotate_days": 30}, headers=H).json()["rotate_days"] == 30
    assert page.post("/settings", json={"rotate_days": 3}, headers=H).status_code == 400
    assert page.post("/revoke", json={"id": key.id}, headers=H).json()["ok"]
    assert parts.keys.check(secret) is None
    changes = [i["what"] for i in page.get("/activity").json()["items"]]
    assert changes == ["revoked", "rotation set", "renamed", "rotation asked"]


def test_logs_on_the_page(page, parts):
    parts.logs.emit(logging.LogRecord("resonant_voice", logging.WARNING, __file__, 1, "tone helper %s", ("stopped",), None))
    lines = page.get("/logs").json()["lines"]
    assert lines[-1]["msg"] == "tone helper stopped" and lines[-1]["level"] == "warning" and lines[-1]["source"] == "server"
    assert page.get("/logs", params={"after": lines[-1]["id"]}).json()["lines"] == []
