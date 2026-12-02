// Product scan: container counts that filter the table.
import { summarizeContainers } from '../shared/containerTypes.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * Chips "csX · 3 csX · 12 adet"; several can be on at once.
 * @param {HTMLElement} target
 * @param {object[]} rows
 * @param {Set<string>} selected - changed in place
 * @param {() => void} onChange
 */
export function renderContainerFilter(target, rows, selected, onChange) {
  const summary = summarizeContainers(rows);
  if (summary.types.length === 0) {
    target.replaceChildren();
    target.hidden = true;
    return;
  }
  const chip = (text, active, onClick) => {
    const button = el('button', `container-chip${active ? ' active' : ''}`, text);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', () => {
      onClick();
      renderContainerFilter(target, rows, selected, onChange);
      onChange();
    });
    return button;
  };
  target.replaceChildren(
    chip(`Tümü: ${summary.containers} yer · ${summary.units} adet`, selected.size === 0, () => selected.clear()),
    ...summary.types.map((type) =>
      chip(`${type.label}: ${type.containers} tane · ${type.units} adet`, selected.has(type.key), () => {
        if (!selected.delete(type.key)) selected.add(type.key);
      })
    )
  );
  target.hidden = false;
}
