"""Picture subtitles burned in → the text subtitle in the same language (dojo/subtitles.py)."""
import subtitles

PGS = {"Type": "Subtitle", "Index": 3, "Codec": "PGSSUB", "Language": "ger"}
PGS_FORCED = {"Type": "Subtitle", "Index": 4, "Codec": "pgssub", "Language": "ger", "IsForced": True}
SRT = {"Type": "Subtitle", "Index": 5, "Codec": "subrip", "Language": "de", "IsExternal": True}
SRT_SDH = {"Type": "Subtitle", "Index": 6, "Codec": "srt", "Language": "ger", "IsHearingImpaired": True}
SRT_FORCED = {"Type": "Subtitle", "Index": 7, "Codec": "srt", "Language": "ger", "Title": "Forced"}
SRT_EN = {"Type": "Subtitle", "Index": 8, "Codec": "srt", "Language": "eng"}


def session(streams, idx, burned=True, commands=("SetSubtitleStreamIndex",), sid="s1", item="i1"):
    return {"Id": sid, "UserName": "guest", "DeviceName": "Samsung TV", "SupportedCommands": list(commands),
            "SupportsRemoteControl": True,
            "NowPlayingItem": {"Id": item, "Name": "Pilot", "SeriesName": "Show", "MediaStreams": [{"Type": "Video", "Index": 0}, *streams]},
            "PlayState": {"SubtitleStreamIndex": idx, "PositionTicks": 600_000_000, "AudioStreamIndex": 1, "MediaSourceId": "m1"},
            "TranscodingInfo": {"TranscodeReasons": ["SubtitleCodecNotSupported"]} if burned else None}


def test_same_language_text_is_picked_over_hearing_impaired():
    assert subtitles.plan(session([PGS, SRT_SDH, SRT, SRT_EN], 3))[1]["Index"] == 5


def test_forced_only_stands_in_for_forced_only():
    assert subtitles.plan(session([PGS_FORCED, SRT, SRT_FORCED], 4))[1]["Index"] == 7
    assert subtitles.plan(session([PGS_FORCED, SRT], 4)) is None       # a full subtitle would show every line
    assert subtitles.plan(session([PGS, SRT_FORCED], 3)) is None


def test_left_alone():
    assert subtitles.plan(session([PGS, SRT], 3, burned=False)) is None          # the player draws it itself
    assert subtitles.plan(session([PGS, SRT_EN], 3)) is None                     # no text in that language
    assert subtitles.plan(session([PGS, SRT], 5)) is None                        # already text
    assert subtitles.plan(session([PGS, SRT], -1)) is None
    assert subtitles.plan(session([dict(PGS, Language="und"), SRT], 3)) is None  # unknown language


class Resp:
    ok = True


def fake_post(sent):
    return lambda url, **kw: sent.append((url, kw)) or Resp()


def test_player_is_started_again_where_it_is_once_per_play(monkeypatch):
    """Emby's subtitle command isn't used: the Samsung app and the web player turn subtitles off on it."""
    sent = []
    monkeypatch.setattr(subtitles.requests, "post", fake_post(sent))
    subtitles._done.clear()
    env = {"EMBY_API_KEY": "k"}
    rows = subtitles.check([session([PGS, SRT], 3)], env, now=1000)
    assert rows[0][-1] == "switched" and len(sent) == 1 and sent[0][0].endswith("/Sessions/s1/Playing")
    assert sent[0][1]["params"] == {"ItemIds": "i1", "PlayCommand": "PlayNow", "StartPositionTicks": 600_000_000,
                                    "SubtitleStreamIndex": 5, "MediaSourceId": "m1", "AudioStreamIndex": 1}
    assert subtitles.check([session([PGS, SRT], 3)], env, now=1010) == []      # the viewer picked it again: kept
    assert subtitles.recent(days=100000)[0]["text"] == "SUBRIP de"


def test_player_without_remote_control_is_left_as_it_is(monkeypatch):
    subtitles._done.clear()
    monkeypatch.setattr(subtitles.requests, "post", lambda *a, **k: (_ for _ in ()).throw(AssertionError))
    x = dict(session([PGS, SRT], 3, sid="s3"), SupportsRemoteControl=False)
    assert subtitles.check([x], {"EMBY_API_KEY": "k"}, now=1000)[0][-1] == "failed"


def test_off_in_settings(monkeypatch):
    subtitles._done.clear()
    monkeypatch.setattr(subtitles.requests, "post", lambda *a, **k: (_ for _ in ()).throw(AssertionError))
    assert subtitles.check([session([PGS, SRT], 3)], {"TEXT_SUBTITLES": "no"}) == []
