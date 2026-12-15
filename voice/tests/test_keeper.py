import pytest

from resonant_voice.keeper import Keeper, NoRoom, Paused
from resonant_voice.models import StandInSounds, StandInTone, StandInWords, VoiceModel


class Big(VoiceModel):
    job = "voice"
    id = "big"
    label = "Big voice"
    size_mb = 2000


def test_pinned_models_stay_and_others_park():
    clock = [0.0]
    words, sounds, tone, big = StandInWords(), StandInSounds(), StandInTone(), Big()
    k = Keeper([words, sounds, tone, big], memory_mb=4000, clock=lambda: clock[0])
    assert k.warm() == []
    assert words.where == sounds.where == "card"
    clock[0] = 1
    k.ready(tone)
    assert tone.where == "card" and k.used_mb() == 3650
    clock[0] = 2
    k.ready(big)  # no room for both: tone (least recently used, not pinned) is parked
    assert tone.where == "parked" and big.where == "card"
    assert words.where == sounds.where == "card"
    assert k.used_mb() <= 4000


def test_too_big_and_pause():
    k = Keeper([StandInWords(), StandInTone()], memory_mb=1000)
    with pytest.raises(NoRoom):
        k.ready(k.for_job("tone"))
    k.warm()
    k.pause()
    assert all(m.where == "off" for m in k.models)
    with pytest.raises(Paused):
        k.ready(k.for_job("words"))
    assert k.resume() == []
    assert k.for_job("words").where == "card"
