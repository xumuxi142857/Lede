from typing import get_args

import pytest
from pydantic import ValidationError

from lede.models import SettingsUpdateRequest, ThemeId
from lede.settings_store import SettingsStore


@pytest.mark.parametrize("theme", get_args(ThemeId))
def test_theme_round_trip_preserves_existing_settings(tmp_path, theme):
    path = tmp_path / "settings.json"
    store = SettingsStore(path)
    store.update_from_payload(language="en", custom_model_path="models/document.onnx", theme="sepia")
    request = SettingsUpdateRequest(theme=theme)
    store.update_from_payload(theme=request.theme)
    restored = SettingsStore(path).load()
    assert restored.preferences.theme == theme
    assert restored.preferences.language == "en"
    assert restored.parser.custom_model_path == "models/document.onnx"


def test_theme_api_rejects_arbitrary_css():
    with pytest.raises(ValidationError):
        SettingsUpdateRequest(theme="url(example)")
