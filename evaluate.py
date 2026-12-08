"""Reproduce the five-clip evaluation and its gap chart."""

import argparse
import csv
from pathlib import Path

from matplotlib.figure import Figure

from notebook_engine import load_engine

CLIPS = (
    ('1917', '1917_CaveIn.mp4', None),
    ('Arrival', 'Arrival.mp4', None),
    ('Deepwater Horizon', 'DeepwaterHorizon_Blowout.mp4', None),
    ('Insidious', 'Insidious.mp4', None),
    ('The Invisible Man', 'InvisibleMan.mp4', (39.00, 40.64)),
)
ROOT = Path(__file__).resolve().parent


def write_gap_chart(named_reports, path):
    figure = Figure(figsize=(9, 4), layout='constrained')
    axis = figure.subplots()
    positions = range(len(named_reports))
    labels = [
        name + ('*' if report['window_sources']['action'] == 'manual' else '')
        for name, report in named_reports
    ]
    for key, label, offset, color in (
        ('original', 'Original', -.18, '#426888'),
        ('comfortmix', 'ComfortMix', .18, '#ad303a'),
    ):
        values = [report[key].get('gap', float('nan')) for _, report in named_reports]
        bars = axis.bar([i + offset for i in positions], values, .36, label=label, color=color)
        axis.bar_label(bars, fmt='%.1f', padding=2, fontsize=9)
    axis.set_xticks(list(positions), labels)
    axis.set_ylabel('Loud RMS minus dialogue RMS (dB)')
    axis.set_title('Loud-to-quiet gap by clip')
    axis.axhline(0, color='#333333', linewidth=.7)
    axis.grid(axis='y', linewidth=.5, alpha=.35)
    axis.set_axisbelow(True)
    axis.set_ylim(-4, 28)
    axis.legend(frameon=False)
    figure.savefig(path, dpi=180)


def write_summary(named_reports, path):
    with path.open('w', encoding='utf-8', newline='') as handle:
        writer = csv.writer(handle)
        metrics = ('dialogue', 'action', 'gap', 'rms', 'peak', 'overFS')
        writer.writerow(
            ['clip', 'duration_s', 'sample_rate_hz', 'dialogue_start_s', 'dialogue_end_s',
             'loud_start_s', 'loud_end_s', 'dialogue_source', 'loud_source']
            + [f'{track}_{metric}' for track in ('original', 'comfortmix') for metric in metrics]
        )
        for name, report in named_reports:
            windows = report['windows']
            writer.writerow([
                name, report['duration'], report['sample_rate'],
                *(windows['dialogue'] or ('', '')), *(windows['action'] or ('', '')),
                report['window_sources']['dialogue'], report['window_sources']['action'],
                *(report[track].get(metric, '') for track in ('original', 'comfortmix')
                  for metric in metrics),
            ])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'results' / 'evaluation')
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    engine = load_engine()
    named_reports = []
    for name, filename, loud in CLIPS:
        clip = ROOT / 'clips' / filename
        report = engine.process_video(clip, output / clip.stem, loud=loud)
        named_reports.append((name, report))
        print(f'{name}: {report["windows"]}', flush=True)
    write_gap_chart(named_reports, output / 'level-gap.png')
    write_summary(named_reports, output / 'measurements.csv')


if __name__ == '__main__':
    main()
