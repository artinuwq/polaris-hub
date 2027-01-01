def test_forge_embed_skips_blocking_telegram_sdk():
    from polaris.api.app import _render_index

    embedded_html = _render_index(forge_embed=True)
    mini_app_html = _render_index()

    assert "telegram-web-app.js" not in embedded_html
    assert '<script src="https://telegram.org/js/telegram-web-app.js"></script>' in mini_app_html
