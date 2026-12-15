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


class SlowTone(StandInTone):
    """Takes as long to load as the test says (MOSS-Audio takes half a minute)."""

    def __init__(self):
        super().__init__()
        import threading

        self.go = threading.Event()
        self.started = threading.Event()

    def _load(self):
        self.started.set()
        assert self.go.wait(5)

    def park(self):  # like MOSS: a 4-bit model is let go, not parked
        if self.where == "card":
            self.unload()


def test_restore_puts_tone_back_in_the_background():
    import threading
    import time

    words, sounds, tone, big = StandInWords(), StandInSounds(), SlowTone(), Big()
    k = Keeper([words, sounds, tone, big], memory_mb=4000)
    tone.go.set()
    assert k.warm() == [] and k.wanted == [tone]
    k.ready(big)  # speaking moves tone off
    assert tone.where == "off" and big.where == "card"
    tone.go.clear()
    marked = k.restore_start()
    assert marked == [tone] and big.where == "parked", "speech parked to make room"
    t = threading.Thread(target=k.restore_finish, args=(tone,))
    t.start()
    assert tone.started.wait(2)
    started = time.monotonic()
    k.ready(words)  # words never wait for tone to load
    assert time.monotonic() - started < 0.5
    got = []
    waiter = threading.Thread(target=lambda: got.append(k.ready(tone)))
    waiter.start()
    time.sleep(0.2)
    assert not got, "a tone job waits for the load"
    tone.go.set()
    waiter.join(2)
    t.join(2)
    assert got == [tone] and tone.where == "card" and not k.loading
    assert k.restore_start() == [], "nothing left to put back"


def test_speech_waits_for_a_tone_load_then_takes_its_place():
    import threading

    words, sounds, tone, big = StandInWords(), StandInSounds(), SlowTone(), Big()
    k = Keeper([words, sounds, tone, big], memory_mb=4000)
    tone.go.set()
    k.warm()
    k.ready(big)
    tone.go.clear()
    k.restore_start()
    t = threading.Thread(target=k.restore_finish, args=(tone,))
    t.start()
    got = []
    waiter = threading.Thread(target=lambda: got.append(k.ready(big)))
    waiter.start()
    waiter.join(0.3)
    assert not got
    tone.go.set()
    waiter.join(2)
    t.join(2)
    assert got == [big] and big.where == "card" and tone.where == "off"


def test_pause_while_tone_loads():
    import threading

    tone = SlowTone()
    k = Keeper([StandInWords(), tone, Big()], memory_mb=4000)
    tone.go.set()
    k.warm()
    k.ready(k.for_job("voice"))
    tone.go.clear()
    k.restore_start()
    t = threading.Thread(target=k.restore_finish, args=(tone,))
    t.start()
    k.pause()
    tone.go.set()
    t.join(2)
    assert all(m.where == "off" for m in k.models) and not k.loading
    assert k.restore_start() == []
