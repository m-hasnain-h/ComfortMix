"""Load the trusted notebook's tagged processing definitions."""

import json
import sys
from pathlib import Path
from types import ModuleType

NOTEBOOK = Path(__file__).with_name('ComfortMix.ipynb')


def load_engine():
    """Execute the definition cells in this project's trusted notebook, never its demos."""
    engine = ModuleType('comfortmix_notebook')
    engine.__file__ = str(NOTEBOOK)
    sys.modules[engine.__name__] = engine
    notebook = json.loads(NOTEBOOK.read_text(encoding='utf-8'))
    for cell in notebook['cells']:
        if cell['cell_type'] == 'code' and 'comfortmix-engine' in cell['metadata'].get('tags', []):
            source = ''.join(cell['source'])
            exec(compile(source, f"{NOTEBOOK.name}:{cell['id']}", 'exec'), engine.__dict__)
    return engine

