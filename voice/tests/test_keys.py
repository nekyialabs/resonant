import pytest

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


def test_rotation_keeps_the_old_key_until_the_new_one_is_used(tmp_path):
    clock = [1000.0]
    keys = KeyStore(tmp_path / "keys.json", now=lambda: clock[0])
    code, _ = keys.make_link_code("VPS")
    key, old = keys.trade(code)
    assert not keys.should_rotate(key)
    assert keys.ask_rotate(key.id) and keys.should_rotate(keys.get(key.id))
    new = keys.rotate(key)
    assert new.startswith("rvk_") and new != old
    # Lost on the way? The old key still works, and asking again gives another.
    assert keys.check(old).id == key.id
    newer = keys.rotate(key)
    assert keys.check(new) is None, "only the last new key handed out counts"
    done = []
    keys.on_rotated = done.append
    clock[0] = 2000.0
    assert keys.check(newer).id == key.id
    assert [k.name for k in done] == ["VPS"]
    assert keys.check(old) is None, "the new key's first use retires the old one"
    k = keys.get(key.id)
    assert k.rotated_at == 2000.0 and k.rotate_asked_at is None and k.next_hash is None
    assert not keys.should_rotate(k)
    # Read back from the file.
    again = KeyStore(tmp_path / "keys.json", now=lambda: clock[0])
    assert again.check(newer).id == key.id and again.check(old) is None


def test_keys_rotate_by_age_and_the_age_is_a_setting(tmp_path):
    clock = [0.0]
    keys = KeyStore(tmp_path / "keys.json", now=lambda: clock[0])
    code, _ = keys.make_link_code("VPS")
    key, _ = keys.trade(code)
    assert keys.rotate_days == 90 and keys.rotation_due(key) == 90 * 86400
    clock[0] = 89 * 86400
    assert not keys.should_rotate(key)
    clock[0] = 91 * 86400
    assert keys.should_rotate(key)
    keys.set_rotate_days(0)
    assert not keys.should_rotate(key) and keys.rotation_due(key) is None
    assert KeyStore(tmp_path / "keys.json").rotate_days == 0, "kept in keys.json"
    with pytest.raises(ValueError):
        keys.set_rotate_days(7)


def test_rename_and_an_older_keys_file(tmp_path):
    f = tmp_path / "keys.json"
    f.write_text('{"keys": [{"id": "a1", "name": "VPS", "hash": "x", "created_at": 5.0, "last_used_at": null}], "links": []}')
    keys = KeyStore(f)
    assert keys.rotate_days == 90 and keys.get("a1").key_made_at() == 5.0
    assert keys.rename("a1", "  Home   server ") and keys.get("a1").name == "Home server"
    assert not keys.rename("a1", "   ") and not keys.rename("nope", "X")
