"""Local Studio server. All audio processing runs in ComfortMix.ipynb."""
import argparse
import json
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from os import environ
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit
from uuid import uuid4

PROJECT = Path(__file__).resolve().parent.parent
STATIC = Path(__file__).resolve().parent / 'web'
MAX_UPLOAD = 256 * 1024 * 1024
TUNING = {'max_boost_db': (0, 9), 'max_cut_db': (0, 20), 'loud_threshold_dbfs': (-32, -12)}
TRACKS = ('original', 'comfortmix')
AUDIO_FILES = {f'{track}{suffix}.wav' for track in TRACKS
               for suffix in ('', '-matched')} | {'processed.wav'}

sys.path.insert(0, str(PROJECT))
from audio_utils import PICTURE_TYPES
from notebook_engine import load_engine

ENGINE = load_engine()
PICTURE_FILES = {'picture' + suffix: kind for suffix, kind in PICTURE_TYPES.items()}
PICTURE_FILES['picture.bin'] = 'application/octet-stream'


def stage_video(source, store, label=None):
    token = uuid4().hex
    with ENGINE.staged_media(source) as (path, scratch, name):
        original, rate = ENGINE.read_soundtrack(path, scratch)
        suffix = path.suffix.lower()
        picture = 'picture' + (suffix if suffix in PICTURE_TYPES else '.bin')
        folder = store / token
        folder.mkdir()
        copyfile(path, folder / picture)
        ENGINE.wavfile.write(folder / 'source.wav', rate, original.astype('float32'))
    return token, {'name': label or name, 'picture': picture}


def comparison(token, source, tuning, sections, store):
    audio, rate = ENGINE.load_audio(store / token / 'source.wav')
    job = uuid4().hex
    target = store / job
    target.mkdir()
    result = ENGINE.studio_preview(audio, rate, target, ENGINE.Settings(**tuning),
                                   sections.get('dialogue'), sections.get('action'))
    return result | {
        'sourceId': token,
        'name': source['name'],
        'tracks': {track: f'/media/{job}/{track}.wav' for track in TRACKS},
        'matchedTracks': {track: f'/media/{job}/{track}-matched.wav' for track in TRACKS}
                         if result.pop('matched') else None,
        'downloadUrl': f'/media/{job}/processed.wav',
        'videoUrl': f"/media/{token}/{source['picture']}",
        'demo': source.get('demo', False),
    }


class Handler(BaseHTTPRequestHandler):
    def trusted(self):
        host = self.headers.get('Host')
        port = self.server.server_port
        origin = self.headers.get('Origin')
        local_hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}
        forwarded_host = self.server.forwarded_host
        if forwarded_host and host in (local_hosts | {forwarded_host}):
            if origin == f'https://{forwarded_host}' or (host == forwarded_host and origin is None):
                return True
        return host in local_hosts and origin in (None, f'http://{host}')

    def send_json(self, data, status=200):
        payload = json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if not self.trusted():
            self.send_error(403)
            return
        route = urlsplit(self.path).path
        assets = {'/': ('index.html', 'text/html; charset=utf-8'),
                  '/style.css': ('style.css', 'text/css; charset=utf-8'),
                  '/app.js': ('app.js', 'text/javascript; charset=utf-8'),
                  '/demo-still.jpg': ('demo-still.jpg', 'image/jpeg')}
        if route in assets:
            name, content_type = assets[route]
            path = STATIC / name
        else:
            parts = route.split('/')
            if (len(parts) != 4 or parts[1] != 'media' or len(parts[2]) != 32
                    or any(ch not in '0123456789abcdef' for ch in parts[2])
                    or (parts[3] not in AUDIO_FILES and parts[3] not in PICTURE_FILES)):
                self.send_error(404)
                return
            path = self.server.store / parts[2] / parts[3]
            content_type = PICTURE_FILES.get(parts[3], 'audio/wav')
        if not path.is_file():
            self.send_error(404)
            return
        size = path.stat().st_size
        start, end = 0, size - 1
        requested = self.headers.get('Range') if route not in assets else None
        if requested:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
            if match and match[1]:
                start = int(match[1])
                end = min(end, int(match[2])) if match[2] else end
            elif match and match[2]:
                start = max(0, size - int(match[2]))
            else:
                start = size
            if start > end:
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{size}')
                self.end_headers()
                return
        remaining = end - start + 1
        self.send_response(206 if requested else 200)
        self.send_header('Content-Type', content_type)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(remaining))
        if route not in assets:
            self.send_header('Accept-Ranges', 'bytes')
        if requested:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.end_headers()
        with path.open('rb') as stream:
            stream.seek(start)
            try:
                while remaining and (chunk := stream.read(min(remaining, 65536))):
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_POST(self):
        if not self.trusted() or self.headers.get('X-ComfortMix') != '1':
            self.send_error(403)
            return
        if self.path != '/api/process':
            self.send_error(404)
            return
        try:
            size = int(self.headers.get('Content-Length', 0))
            uploaded = self.headers.get('Content-Type') == 'application/octet-stream'
            if not 0 < size <= (MAX_UPLOAD if uploaded else 16384):
                raise ValueError('Choose a video up to 256 MB.')
            tuning = json.loads(self.headers.get('X-Tuning', '{}'))
            if not isinstance(tuning, dict) or any(
                key not in TUNING or not isinstance(value, (float, int))
                or not TUNING[key][0] <= value <= TUNING[key][1] for key, value in tuning.items()
            ):
                raise ValueError('Processing settings are out of range.')
            payload = {} if uploaded else json.loads(self.rfile.read(size))
            sections = payload.get('sections', {})
            if not isinstance(sections, dict) or any(
                key not in {'dialogue', 'action'} or not isinstance(interval, list)
                or len(interval) != 2 or not all(isinstance(t, (int, float)) for t in interval)
                for key, interval in sections.items()
            ):
                raise ValueError('Each manual range needs a start and end time.')
            token = payload.get('sourceId')
            if token:
                source = self.server.sources.get(token)
                if source is None:
                    raise ValueError('This clip has expired. Load it again.')
            elif uploaded:
                name = Path(unquote(self.headers.get('X-Filename', 'video'))).name or 'video'
                with TemporaryDirectory() as directory:
                    path = Path(directory) / ('upload' + Path(name).suffix)
                    with path.open('wb') as stream:
                        remaining = size
                        while remaining:
                            chunk = self.rfile.read(min(remaining, 65536))
                            if not chunk:
                                raise ValueError('The file upload was incomplete.')
                            stream.write(chunk)
                            remaining -= len(chunk)
                    token, source = stage_video(path, self.server.store, name)
            else:
                location = payload.get('source', '').strip()
                if not location:
                    raise ValueError('Choose a video or enter a direct video URL.')
                if location == 'demo':
                    token, source = stage_video(ENGINE.DEMO, self.server.store, 'Insidious · Red-Faced Demon')
                    source['demo'] = True
                else:
                    if '://' not in location:
                        location = PROJECT / Path(location).expanduser()
                    token, source = stage_video(location, self.server.store)
            self.server.sources[token] = source
            result = comparison(token, source, tuning, sections, self.server.store)
        except (OSError, ValueError, RuntimeError, TypeError) as error:
            self.send_json({'error': str(error)}, 400)
            return
        self.send_json(result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8766)
    args = parser.parse_args()
    with TemporaryDirectory(prefix='comfortmix-studio-') as directory:
        with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
            server.store = Path(directory)
            server.sources = {}
            name = environ.get('CODESPACE_NAME')
            domain = environ.get('GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN')
            server.forwarded_host = (
                f'{name}-{server.server_port}.{domain}'
                if environ.get('CODESPACES') == 'true' and name and domain else None
            )
            print(f'ComfortMix Studio · http://127.0.0.1:{server.server_port}', flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
