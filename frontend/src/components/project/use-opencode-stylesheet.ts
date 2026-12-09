import { onCleanup } from 'solid-js';
import opencodeCss from '@/index.css?inline';

let holders = 0;
let stylesheet: HTMLStyleElement | undefined;

export function useOpencodeStylesheet() {
  holders += 1;
  if (!stylesheet) {
    stylesheet = document.createElement('style');
    stylesheet.dataset.opencodeStylesheet = '';
    stylesheet.textContent = opencodeCss;
    document.head.append(stylesheet);
  }
  onCleanup(() => {
    holders -= 1;
    if (holders > 0) return;
    stylesheet?.remove();
    stylesheet = undefined;
  });
}
