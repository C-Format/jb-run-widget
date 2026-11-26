// Icons of configuration types, inline so they keep their brand colors (resources/types, 16×16).
import browser from '../resources/types/browser.svg';
import cargo from '../resources/types/cargo.svg';
import django from '../resources/types/django.svg';
import fastapi from '../resources/types/fastapi.svg';
import flask from '../resources/types/flask.svg';
import gobuild from '../resources/types/gobuild.svg';
import gotest from '../resources/types/gotest.svg';
import java from '../resources/types/java.svg';
import jvmremote from '../resources/types/jvmremote.svg';
import node from '../resources/types/node.svg';
import nodeattach from '../resources/types/nodeattach.svg';
import npm from '../resources/types/npm.svg';
import pyremote from '../resources/types/pyremote.svg';
import pytest from '../resources/types/pytest.svg';
import python from '../resources/types/python.svg';
import { type TypeIcon, typeIcon } from '../src/shared/icons';
import type { Kind } from '../src/shared/types';

const SVG: Record<TypeIcon, string> = {
  python, fastapi, django, flask, pytest, pyremote, node, npm, browser, nodeattach, cargo, gobuild, gotest, java, jvmremote,
};

export function kindIconHtml(kind: Kind, type?: string): string {
  const icon = typeIcon(kind, type);
  // (Trimmed: the line break at the end of the file would be text of the row.)
  return 'svg' in icon ? `<span class="ticon">${SVG[icon.svg].trim()}</span>` : `<span class="ticon codicon codicon-${icon.codicon}"></span>`;
}
