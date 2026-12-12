// SPDX-License-Identifier: MIT OR Apache-2.0
// Shared by stdio, --help, the desktop extension and the tool reference.
import { authoringReadTools } from './authoring.js';
import { createEditTools } from './edits.js';
import { createFilmTools } from './film.js';
import { createRiggingTools } from './rigging.js';
import { createScriptTools } from './scripting.js';
import { createSceneTools } from './scene.js';
import { createTools } from './tools.js';

export function projectTools(workspace) {
  return [...createTools(workspace), ...createEditTools(workspace), ...createFilmTools(workspace), ...createRiggingTools(workspace), ...createSceneTools(workspace), ...createScriptTools(workspace), ...authoringReadTools(workspace)];
}
