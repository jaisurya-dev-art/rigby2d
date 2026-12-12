// SPDX-License-Identifier: MIT OR Apache-2.0
// The Edit menu shares its actions and shortcut labels with the active keyboard preset.
import { t } from './i18n.js';
import { ACTIONS, shortcutLabel } from './keymap.js';
import { TRANSFORM_CHANNELS } from './channels.js';

const names = new Map(ACTIONS);

// Status messages can be whole sentences. Keep the full step in the tooltip.
function historyItem(label, steps, labels) {
  const step = steps.length && labels.at(-1);
  if (!step || step === t('Edit')) return { label, disabled: !steps.length };
  const short = step.length > 32 ? step.slice(0, 31).trimEnd() + '…' : step;
  return { label: label + ' · ' + short, title: step };
}

export function editMenu(app, { setup, clipboard, submenu, run, newDrawing, reversePreview }) {
  const item = (id, label, options = {}) => ({
    label, shortcut: shortcutLabel(app.keymap, id), action: () => run(id),
    commandLabel: t(names.get(id)), ...options,
  });
  const { history, sel, doc } = app;
  const bones = app.selectedBones();
  const slot = sel?.slot;
  const base = new Set(bones.length ? bones : slot != null ? [doc.slots[slot].bone] : []);
  const anim = setup ? null : app.currentAnimation();
  const pending = !setup && app.pending.size > 0;
  const keys = !!anim && app.selectedKeys.size > 0;
  const canPaste = !!anim && clipboard;
  const canDuplicate = setup && sel?.bone > 0;
  const vector = app.vectorEdit;
  const canDelete = vector
    ? !!(app.vectorTool?.pen || vector.point || vector.selected?.length)
    : keys || (setup && (bones.some((b) => b > 0) || slot != null || app.meshEdit?.selection?.size || app.meshEdit?.selected != null || app.shapeEdit?.selected != null));
  return [
    item('edit.undo', t('Undo'), historyItem(t('Undo'), history.undo, history.undoLabels)),
    item('edit.redo', t('Redo'), historyItem(t('Redo'), history.redo, history.redoLabels)),
    // Every step with what it did; pick one to go back (or forward) to it.
    submenu(t('Undo history'), () => {
      const { done, undone } = app.historyEntries();
      const items = [
        ...done.slice(-24).map((e) => ({ label: e.label, title: t('Go back to before this step'), action: () => app.jumpHistory(e.offset) })),
        { label: t('Now'), checked: true, disabled: true, action: () => {} },
        ...undone.slice(0, 12).map((e) => ({ label: e.label, class: 'weak', title: t('Redo up to this step'), action: () => app.jumpHistory(e.offset) })),
      ];
      return done.length || undone.length ? items : [{ label: t('Nothing to undo yet'), disabled: true, action: () => {} }];
    }),
    'separator',
    submenu(t('Keyframes'), [
      item('key.changed', t('Key changed properties'), { disabled: !pending }),
      item('key.tool', t('Key current tool'), { disabled: setup || !bones.length || !(app.tool === 'pose' || TRANSFORM_CHANNELS.includes(app.tool)) }),
      item('key.transforms', t('Key all transforms'), { disabled: setup || !bones.length }),
      item('key.shown', t('Key everything shown'), { disabled: !anim || !(pending || anim.bones.some((tl) => TRANSFORM_CHANNELS.some((ch) => tl[ch].length))) }),
      'separator',
      item('edit.cutKeys', t('Cut keys'), { disabled: !keys }),
      item('edit.copyKeys', t('Copy keys'), { disabled: !keys }),
      item('edit.pasteKeys', t('Paste keys'), { disabled: !canPaste }),
      item('edit.pasteKeysReversed', t('Paste reversed'), { disabled: !canPaste, onpreview: canPaste ? reversePreview : null }),
    ]),
    submenu(t('Pose'), [
      item('pose.copy', t('Copy pose'), { title: t('The selected bones (or every bone) as they are posed now') }),
      item('pose.paste', t('Paste pose'), { disabled: !app.poseClipboard }),
      item('pose.pasteFlipped', t('Paste flipped'), { disabled: !app.poseClipboard, title: t('Left and right swapped (bones named _l/_r, .L/.R, left/right), centre bones turned the other way') }),
    ]),
    'separator',
    { label: t('New vector drawing'), disabled: !setup, title: t('A new part on the selected bone to draw in with vector brush and pen tools'), action: newDrawing },
    item('edit.duplicate', t('Duplicate bone'), { disabled: !canDuplicate, title: t('The selected bone with every bone below it and their slots') }),
    item('edit.mirrorDuplicate', t('Mirror to the other side'), { disabled: !canDuplicate, title: t('A copy of the selected branch on the other side: arm_l becomes arm_r, mirrored') }),
    item('edit.delete', t('Delete selection'), { disabled: !canDelete }),
    'separator',
    submenu(t('Select'), [
      item('select.all', t('All bones')),
      item('select.none', t('Deselect'), { disabled: !sel && !bones.length && !app.selectedKeys.size && !app.pick && !app.warpEdit }),
      'separator',
      item('select.parent', t('Parent'), { disabled: ![...base].some((b) => doc.bones[b].parent != null) }),
      item('select.children', t('Children'), { disabled: !base.size || !doc.bones.some((b) => base.has(b.parent)) }),
      item('select.branch', t('Whole branch'), { disabled: !base.size }),
    ]),
    'separator',
    item('app.preferences', t('Preferences…')),
  ];
}
