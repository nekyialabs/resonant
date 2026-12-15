import os
import sys
from pathlib import Path

import numpy as np
import pytest

from resonant_voice.config import Config
from resonant_voice.hearing import even_out
from resonant_voice.server import choose_models
from resonant_voice.tone import MossTone, plain

HERE = Path(__file__).parent


def test_tone_words_stay_plain():
    got = plain(
        "The speaker sounds tired and slightly hesitant. Her voice is soft and breathy. "
        "She has a non-native accent. She speaks slowly. The overall impression is of a reserved personality. It trails off."
    )
    assert got == "The speaker sounds tired and slightly hesitant. The voice is soft and breathy. The speaker speaks slowly."


def test_tone_drops_character_guesses_and_he_or_she():
    got = plain(
        "His speech is quick and bright. The speaker seems introverted. She is not fully confident. "
        "Someone asked her to repeat it. The pace picks up near the end. Her delivery is warm."
    )
    assert got == "The speech is quick and bright. The pace picks up near the end. The delivery is warm."


def test_tone_helper_round_trip(tmp_path):
    tone = MossTone(sys.executable, tmp_path, tmp_path, tmp_path, worker=HERE / "fake_tone_worker.py")
    tone.load()
    try:
        assert tone.where == "card"
        r = tone.run(np.full(16000, 0.3, dtype=np.float32))
        assert r["description"] == "The voice is soft and the speaker speaks slowly over 16000 samples. The pace is even. The pitch is low."
        for quiet in (np.zeros(0, dtype=np.float32), np.zeros(16000 * 5, dtype=np.float32), np.ones(10, dtype=np.float32)):
            with pytest.raises(RuntimeError, match="no voice in it"):
                tone.run(quiet)  # silence or a blip: the tone model isn't asked
        assert tone.run(np.full(16000, 0.3, dtype=np.float32))["description"].endswith("The pitch is low."), "still answering after those"
    finally:
        tone.park()
    assert tone.where == "off" and tone.proc is None


def test_tone_hears_at_most_half_a_minute_from_where_the_talking_starts(tmp_path):
    from resonant_voice.tone import listen_window

    wave = np.zeros(240 * 16000, dtype=np.float32)
    wave[5 * 16000 :] = 0.3  # quiet for five seconds, then talking for nearly four minutes
    got = listen_window(wave)
    assert len(got) == 30 * 16000
    assert abs(got[0]) < 0.01 and got[16000 // 4] == np.float32(0.3), "starts a quarter second before the talking"
    assert len(listen_window(np.zeros(16000, dtype=np.float32))) == 0, "silence: nothing for the tone model"


def test_quiet_recordings_are_turned_up_for_the_sound_model():
    t = np.arange(16000) / 16000
    quiet = (0.008 * np.sin(2 * np.pi * 300 * t)).astype(np.float32)  # about -42 dBFS
    loud = even_out(quiet)
    assert 0.08 < np.abs(loud).max() < 0.99
    already = (0.5 * np.sin(2 * np.pi * 300 * t)).astype(np.float32)
    assert even_out(already) is already


def test_model_choices(tmp_path):
    def models(**env):
        return [m.id for m in choose_models(Config(data_dir=tmp_path, env=env))]

    assert models() == ["cohere", "ced-base"]
    assert models(RESONANT_VOICE_WORDS="cohere-nano", RESONANT_VOICE_SOUNDS="ced-small") == ["cohere-nano", "ced-small"]
    assert models(RESONANT_VOICE_WORDS="off", RESONANT_VOICE_SOUNDS="off", RESONANT_VOICE_TONE_PYTHON="py", RESONANT_VOICE_MOSS_CODE="c") == ["moss-audio-4b"]
    assert models(RESONANT_VOICE_STANDIN="1") == ["stand-in-words", "stand-in-sounds", "stand-in-tone", "stand-in-voice"]
    assert models(RESONANT_VOICE_WORDS="off", RESONANT_VOICE_SOUNDS="off", RESONANT_VOICE_SPEECH_PYTHON="py") == ["qwen3-tts-1.7b"]
    assert models(RESONANT_VOICE_WORDS="off", RESONANT_VOICE_SOUNDS="off", RESONANT_VOICE_SPEECH_PYTHON="py", RESONANT_VOICE_SPEECH="off") == []
    with pytest.raises(ValueError):
        models(RESONANT_VOICE_WORDS="whisper")
    with pytest.raises(ValueError):
        models(RESONANT_VOICE_TONE="moss")
    with pytest.raises(ValueError):
        models(RESONANT_VOICE_SPEECH="qwen")


MODELS = os.environ.get("RESONANT_VOICE_TEST_MODELS")


@pytest.mark.skipif(not MODELS, reason="set RESONANT_VOICE_TEST_MODELS to a folder holding ced-base/ and silero_vad.onnx")
def test_real_ced_and_silero():
    from resonant_voice.hearing import CedSounds, Silero

    ced = CedSounds(Path(MODELS), "base", provider="cpu")
    ced.load()
    t = np.arange(16000 * 3) / 16000
    rows = ced.run((0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32))["rows"]
    assert [r["at"] for r in rows] == [0.0, 1.0, 2.0] and rows[0]["scores"]
    assert Silero(Path(MODELS)).pieces(np.zeros(16000 * 2, dtype=np.float32)) == []
