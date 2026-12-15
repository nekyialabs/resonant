from resonant_voice.keys import KEY_PREFIX, KeyStore


def test_link_trades_once_for_a_key(tmp_path):
    store = KeyStore(tmp_path / "keys.json")
    code, _ = store.make_link_code("VPS")
    key, secret = store.trade(code)
    assert secret.startswith(KEY_PREFIX) and key.name == "VPS"
    assert store.trade(code) is None, "a link works once"
    assert store.check(secret).id == key.id
    assert secret not in (tmp_path / "keys.json").read_text(), "only a hash is kept"


def test_old_links_and_wrong_keys_fail(tmp_path):
    t = [1000.0]
    store = KeyStore(tmp_path / "keys.json", now=lambda: t[0])
    code, _ = store.make_link_code("VPS")
    t[0] += 11 * 60
    assert store.trade(code) is None
    assert store.check("rvk_nothing") is None
    assert store.check(None) is None


def test_disconnect_and_other_writers(tmp_path):
    a = KeyStore(tmp_path / "keys.json")
    b = KeyStore(tmp_path / "keys.json")  # the command line, beside the running server
    code, _ = b.make_link_code("Laptop")
    key, secret = a.trade(code)
    assert b.check(secret)
    assert b.revoke("Laptop")
    assert a.check(secret) is None


def test_each_keys_first_use_is_written(tmp_path):
    t = [1000.0]
    store = KeyStore(tmp_path / "keys.json", now=lambda: t[0])
    _, a = store.trade(store.make_link_code("PC")[0])
    _, b = store.trade(store.make_link_code("VPS")[0])
    store.check(a)
    t[0] += 5
    store.check(b)  # seconds after another key's use: still written
    seen = {k.name: k.last_used_at for k in KeyStore(tmp_path / "keys.json").keys()}
    assert seen == {"PC": 1000.0, "VPS": 1005.0}
