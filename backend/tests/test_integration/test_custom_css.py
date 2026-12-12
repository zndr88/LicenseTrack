from app.config import settings


async def test_missing_custom_css_is_an_empty_stylesheet(test_app, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "CUSTOM_CSS_PATH", str(tmp_path / "custom.css"))

    resp = await test_app.get("/custom.css")

    assert resp.status_code == 200
    assert resp.content == b""
    assert resp.headers["content-type"].startswith("text/css")
    assert resp.headers["cache-control"] == "no-cache"


async def test_custom_css_is_served_without_sign_in(test_app, tmp_path, monkeypatch):
    css = tmp_path / "custom.css"
    css.write_bytes(b":root { --accent: #b00020; }\n")
    monkeypatch.setattr(settings, "CUSTOM_CSS_PATH", str(css))

    resp = await test_app.get("/custom.css")

    assert resp.status_code == 200
    assert resp.text == ":root { --accent: #b00020; }\n"
    assert resp.headers["content-type"].startswith("text/css")
    assert resp.headers["cache-control"] == "no-cache"


async def test_custom_css_changes_are_picked_up_without_a_restart(test_app, tmp_path, monkeypatch):
    css = tmp_path / "custom.css"
    css.write_text("a { color: red; }", encoding="utf-8")
    monkeypatch.setattr(settings, "CUSTOM_CSS_PATH", str(css))
    assert (await test_app.get("/custom.css")).text == "a { color: red; }"

    css.write_text("a { color: blue; }", encoding="utf-8")

    assert (await test_app.get("/custom.css")).text == "a { color: blue; }"


async def test_a_directory_at_the_path_gives_an_empty_stylesheet(test_app, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "CUSTOM_CSS_PATH", str(tmp_path))

    resp = await test_app.get("/custom.css")

    assert resp.status_code == 200
    assert resp.content == b""


async def test_default_location_is_beside_the_storage_folder(test_app, tmp_path, monkeypatch):
    (tmp_path / "custom.css").write_text("body { margin: 0; }", encoding="utf-8")
    monkeypatch.setattr(settings, "CUSTOM_CSS_PATH", "")
    monkeypatch.setattr(settings, "STORAGE_PATH", str(tmp_path / "storage"))

    resp = await test_app.get("/custom.css")

    assert resp.text == "body { margin: 0; }"
