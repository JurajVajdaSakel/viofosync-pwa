from __future__ import annotations

import bcrypt

from web.auth import Auth


def test_auth_accepts_pre_hashed_password() -> None:
    digest = bcrypt.hashpw(b"hunter2-twelve-chars", bcrypt.gensalt()).decode()
    auth = Auth(password_hash=digest, secret="x" * 64)
    assert auth.check_password("hunter2-twelve-chars") is True
    assert auth.check_password("wrong") is False


def test_auth_rotate_secret_invalidates_old_session_tokens() -> None:
    digest = bcrypt.hashpw(b"hunter2-twelve-chars", bcrypt.gensalt()).decode()
    auth = Auth(password_hash=digest, secret="a" * 64)
    from fastapi import Response
    resp = Response()
    old_token = auth.issue_session(resp)
    auth.rotate_secret("b" * 64)
    assert auth.validate_session(old_token) is False


def test_auth_update_password_hash_swaps_in_place() -> None:
    digest1 = bcrypt.hashpw(b"old-password-twelve", bcrypt.gensalt()).decode()
    digest2 = bcrypt.hashpw(b"new-password-twelve", bcrypt.gensalt()).decode()
    auth = Auth(password_hash=digest1, secret="x" * 64)
    auth.update_password_hash(digest2)
    assert auth.check_password("old-password-twelve") is False
    assert auth.check_password("new-password-twelve") is True


def test_rotate_secret_endpoint_invalidates_all_sessions(
    tmp_config_dir, tmp_recordings_dir, monkeypatch,
) -> None:
    from fastapi.testclient import TestClient

    from web import settings as settings_mod
    from web.app import create_app
    from web.auth import SESSION_COOKIE
    from web.services.sync_worker import SyncWorker

    class _FakeMqtt:
        def __init__(self, **kwargs): pass
        def start(self): pass
        async def stop(self): pass
        async def on_settings_changed(self, keys, snap): pass

    pw = "hunter2-twelve-chars"
    settings_mod.reset_for_tests()
    p = settings_mod.get_provider()
    data = p._store.load()
    data["WEB_PASSWORD_HASH"] = bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()
    p._store.write(data)
    settings_mod.reset_for_tests()

    monkeypatch.setattr(SyncWorker, "start", lambda self: None)
    monkeypatch.setattr("web.app.MqttService", _FakeMqtt)

    with TestClient(create_app()) as c:
        r1 = c.post("/api/auth/login", json={"password": pw})
        tok1, csrf1 = c.cookies[SESSION_COOKIE], r1.json()["csrf"]
        r2 = c.post("/api/auth/login", json={"password": pw})
        tok2 = c.cookies[SESSION_COOKIE]
        assert r2.status_code == 200

        c.cookies.set(SESSION_COOKIE, tok1)
        rot = c.post("/api/settings/rotate-secret", headers={"x-csrf-token": csrf1})
        assert rot.status_code == 200

        for tok in (tok1, tok2):
            c.cookies.set(SESSION_COOKIE, tok)
            assert c.get("/api/auth/me").status_code == 401
            assert c.get("/api/auth/check").status_code == 401
    settings_mod.reset_for_tests()
