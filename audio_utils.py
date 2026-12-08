"""Shared audio measurements, media input, and gain controls."""

from contextlib import contextmanager
from pathlib import Path
from shutil import copyfileobj, which
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen

import numpy as np
from scipy.io import wavfile


EPS = 1e-12


PICTURE_TYPES = {
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
    '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
    '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg', '.ogv': 'video/ogg',
    '.3gp': 'video/3gpp', '.ts': 'video/mp2t',
}


def as_audio(audio):
    audio = np.asarray(audio, dtype=np.float64)
    if audio.ndim == 1:
        audio = audio[:, None]
    if audio.ndim != 2 or min(audio.shape) == 0:
        raise ValueError('Expected nonempty samples × channels audio.')
    if not np.all(np.isfinite(audio)):
        raise ValueError('Audio contains NaN or infinity.')
    return audio


def to_db(amplitude):
    return 20 * np.log10(np.maximum(amplitude, EPS))


def from_db(db):
    return 10 ** (np.asarray(db) / 20)


def load_audio(path):
    try:
        sr, audio = wavfile.read(str(path))
    except ValueError as error:
        try:
            import soundfile as sf
            audio, sr = sf.read(str(path), always_2d=True)
        except (ImportError, RuntimeError, ValueError):
            raise ValueError(
                'Cannot decode this WAV. Convert it to PCM WAV, or install '
                'SoundFile for additional encodings: %pip install soundfile'
            ) from error
    if audio.dtype == np.uint8:
        audio = (audio.astype(float) - 128) / 128
    elif np.issubdtype(audio.dtype, np.signedinteger):
        audio = audio.astype(float) / (float(np.iinfo(audio.dtype).max) + 1)
    return as_audio(audio), int(sr)


def extract(audio, sr, interval):
    start, end = interval
    if not 0 <= start < end <= len(audio) / sr:
        raise ValueError(f'Invalid section {interval}; duration is {len(audio)/sr:.3f} s.')
    result = audio[int(round(start * sr)):int(round(end * sr))]
    if len(result) == 0:
        raise ValueError('Section must contain at least one sample.')
    return result


def rms(audio):
    return float(np.sqrt(np.mean(as_audio(audio) ** 2)))


def match_dialogue(reference, candidate, sr, interval):
    reference_rms = rms(extract(reference, sr, interval))
    candidate_rms = rms(extract(candidate, sr, interval))
    if min(reference_rms, candidate_rms) < EPS:
        raise ValueError('Cannot level-match silent sections.')
    return candidate * (reference_rms / candidate_rms)


def smooth_gain(target, sr, attack_ms=25.0, release_ms=350.0):
    if sr <= 0 or min(attack_ms, release_ms) <= 0:
        raise ValueError('Sample rate and smoothing times must be positive.')
    attack = np.exp(-1 / (sr * attack_ms / 1000))
    release = np.exp(-1 / (sr * release_ms / 1000))
    result = np.empty_like(target, dtype=float)
    previous = 0.0
    for n, value in enumerate(target):
        coefficient = attack if value < previous else release
        previous = coefficient * previous + (1 - coefficient) * value
        result[n] = previous
    return result


def peak_limiter(audio, sr, ceiling_dbfs=-1.0, anticipation_ms=5.0, release_ms=100.0):
    audio = as_audio(audio)
    if sr <= 0 or min(anticipation_ms, release_ms) <= 0 or ceiling_dbfs > 0:
        raise ValueError('Use positive times/sample rate and a ceiling at or below 0 dBFS.')
    envelope = np.max(np.abs(audio), axis=1)
    anticipation = np.exp(-1 / (sr * anticipation_ms / 1000))
    release = np.exp(-1 / (sr * release_ms / 1000))
    for n in range(len(envelope) - 2, -1, -1):
        envelope[n] = max(envelope[n], anticipation * envelope[n + 1])
    for n in range(1, len(envelope)):
        envelope[n] = max(envelope[n], release * envelope[n - 1])
    gain = np.minimum(1.0, from_db(ceiling_dbfs) / np.maximum(envelope, EPS))
    return audio * gain[:, None], gain


def ffmpeg_executable():
    executable = which('ffmpeg')
    if executable:
        return executable
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError):
        return None


@contextmanager
def staged_media(source):
    with TemporaryDirectory() as temp_dir:
        scratch = Path(temp_dir)
        if isinstance(source, Path) or '://' not in source:
            path = Path(source).expanduser()
            yield path, scratch, path.name
            return

        location = urlsplit(source)
        name = Path(unquote(location.path)).name or 'download'
        staged = scratch / ('source' + Path(name).suffix)
        if location.scheme in {'http', 'https', 'file'}:
            stream = urlopen(source, timeout=60)
        else:
            try:
                import fsspec
            except ImportError as error:
                raise ImportError('Install fsspec and the backend for this file store.') from error
            stream = fsspec.open(source, 'rb')
        with stream as input_file, staged.open('wb') as destination:
            copyfileobj(input_file, destination)
        yield staged, scratch, name


def envelope(audio, points=640):
    edges = np.linspace(0, len(audio), min(points, len(audio)) + 1, dtype=int)
    return [[float(np.min(audio[start:end])), float(np.max(audio[start:end]))]
            for start, end in zip(edges[:-1], edges[1:])]


def scene_metrics(audio, rate, sections):
    peak = float(np.max(np.abs(audio)))
    report = dict(peak=float(to_db(peak)), rms=float(to_db(rms(audio))),
                  overFS=int(np.count_nonzero(np.abs(audio) > 1)))
    if sections:
        dialogue = float(to_db(rms(extract(audio, rate, sections['dialogue']))))
        action = float(to_db(rms(extract(audio, rate, sections['action']))))
        report.update(dialogue=dialogue, action=action, gap=action - dialogue)
    return report
