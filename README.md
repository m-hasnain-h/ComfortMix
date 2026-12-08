# ComfortMix

ComfortMix raises quiet dialogue and reduces loud effects within a movie scene. It processes the soundtrack while preserving the original video. The browser Studio lets you switch between the original and processed audio, match dialogue levels for listening, drag the detected time windows, and download the processed WAV.

## Demo

[▶ Watch the 43-second ComfortMix walkthrough](clips/comfortmix-walkthrough.mp4)

Hear the same passage from *Insidious* twice. First, listen to the original
soundtrack, where a quiet line is followed by a sudden jump scare. Then
listen to ComfortMix bring the dialogue forward and reduce the jump scare
while keeping the original picture.

The walkthrough shows how to:

- **Load the demo** and see where ComfortMix detects dialogue and loud effects.
- **Compare soundtracks** over the same playback range.
- **Adjust a scene window** on the waveform and reapply processing.
- **Export the processed soundtrack** as a WAV file.


## Run locally

Use Python 3.12 or 3.13. Open a terminal in this folder and run:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python studio/server.py
```

On Windows PowerShell, create the environment with `py -3.12 -m venv .venv` and activate it with `.\.venv\Scripts\Activate.ps1`. Then use the same install and server commands.

Open [ComfortMix Studio](http://127.0.0.1:8766/) while the server is running. Click **Load demo** for the *Insidious* scene, or upload a video up to 60 seconds and 256 MB. A direct media URL is also supported. For playback across browsers, use an MP4 with H.264 video and AAC audio. The package uses a system FFmpeg if available and otherwise looks for the FFmpeg binary bundled by `imageio-ffmpeg`.

To work in Python, run `python -m jupyterlab` from the same environment and open [ComfortMix.ipynb](ComfortMix.ipynb). Run the cells in order for the demo. The final section accepts other clips and direct media URLs. Outputs go to `results/`.

## Run in a GitHub browser

The full Studio can run from a **private forwarded port in GitHub Codespaces**. GitHub Pages serves static files and cannot run this Python server. See [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) and [Codespaces port forwarding](https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace).

1. In the GitHub repository, choose **Code → Codespaces → Create codespace**. The dev container installs Python dependencies, including the CPU builds of PyTorch and TorchAudio.
2. Once setup finishes, run `python studio/server.py` in the Codespaces terminal.
3. In the **Ports** panel, open port **8766** in the browser. Leave its visibility set to **Private**.

## How it works

1. **Extract the soundtrack.** FFmpeg reads the first audio track. The five evaluation files are sampled at 44.1 kHz.
2. **Find the two windows.** A 35 Hz Butterworth high-pass reduces rumble. Short-time RMS tracks level, peaks capture sharp spikes, and spectral flux from a Hann-windowed FFT helps locate sudden changes. Silero identifies likely speech. In Studio, you can override the selected windows.
3. **Boost dialogue and ease loud effects.** Upward expansion and a small presence-band boost lift quiet speech. The loud-event cut fades in over 45 ms, then responds with 20 ms attack and 130 ms release. A separate limiter caps sample peaks at −1 dBFS.
4. **Compare over the same timestamps.** A fixed-gain peak normalization changes both windows by the same dB amount, which leaves their gap unchanged. Dialogue matching is available for the separate listening comparison.

## Evaluation

A course-project evaluation used five movie excerpts, as shown in the final presentation. The table measures short-time passages at the same timestamps before and after processing. The **signed gap** is the loud-window RMS level minus the dialogue-window RMS level. Changes are in dB.

| Clip | Length (s) | Dialogue change | Loud change | Gap before | Gap after | Samples over full scale |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| *1917* | 25.03 | +6.01 | −3.56 | 10.96 | 1.39 | 0 → 0 |
| *Arrival* | 30.24 | +4.48 | −9.16 | 16.32 | 2.68 | 0 → 0 |
| *Deepwater Horizon* | 35.26 | +2.62 | −5.90 | 7.10 | −1.42 | 0 → 0 |
| *Insidious* | 20.07 | +4.76 | −10.21 | 23.78 | 8.81 | 2 → 0 |
| *The Invisible Man*\* | 40.64 | +4.88 | −0.35 | 7.92 | 2.69 | 0 → 0 |
| **Mean / total count** | | **+4.55** | **−5.84** | **13.22** | **2.83** | **2 → 0** |

\* The detector missed the scream in *The Invisible Man*. The loud window was set manually to **39.00–40.64 s** and dialogue detection remained automatic. In *Deepwater Horizon*, the processed blowout window averaged 1.42 dB below dialogue. These are measurements of the signal. The evaluation did not measure listener comfort or perceived impact.

![Grouped bar chart showing the signed loud-to-quiet gap for each film before and after processing](docs/figures/level-gap.png)

The *Insidious* diagnostic shows the waveform, short-time levels, applied gain, and power spectrum. The blue region marks the detected dialogue and the orange region marks the jump scare.

![ComfortMix diagnostic for Insidious showing a dialogue boost around 8 seconds and loud-event attenuation from about 14 to 17 seconds](docs/figures/insidious-diagnostic.png)

To reproduce the evaluation, run `python evaluate.py`. The command writes graphs, JSON reports, processed WAVs, and a summary CSV under `results/evaluation/`. The [measurements CSV](docs/measurements/measurements.csv) includes window timestamps, selection methods, whole-clip measurements, and the raw values behind the README table.

## Project files

| Path | Contents |
| --- | --- |
| [ComfortMix.ipynb](ComfortMix.ipynb) | Processing notebook and demonstration |
| [audio_utils.py](audio_utils.py), [notebook_engine.py](notebook_engine.py) | Shared audio helpers and notebook loader |
| [studio/](studio/) | Python server and browser interface |
| [clips/](clips/) | Evaluation videos, the demo, and media credits |
| [evaluate.py](evaluate.py) | Five-clip evaluation and chart generation |

Built by **Muhammad Hasnain Haider** for Cornell Tech's ECE 5415 Digital Signals course. See the [clip credits](clips/README.md) before publishing the media.
