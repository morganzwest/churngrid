/**
 * Runs before the first paint, so that a dark screen never flashes white. Needs the page's nonce. It is in a file of its
 * own, without `use client`, because the server has to write the text itself into the page.
 */
export const THEME_SCRIPT = `(()=>{const m=document.cookie.match(/(?:^|; )theme=(light|dark)/);document.documentElement.dataset.theme=m?m[1]:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'})()`;
