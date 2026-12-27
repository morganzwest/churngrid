/** Colours code. Small on purpose: only the languages that ChurnGrid shows. */
export type Language = 'json' | 'bash' | 'python' | 'js' | 'sql';
export type Tone = 'k' | 's' | 'n' | 'l' | 'p' | 'f' | 'c';

const RULES: Record<Language, [RegExp, Tone][]> = {
  json: [
    [/"(?:\\.|[^"\\])*"(?=\s*:)/y, 'p'],
    [/"(?:\\.|[^"\\])*"/y, 's'],
    [/-?\d+(?:\.\d+)?(?:e-?\d+)?/y, 'n'],
    [/\b(?:true|false|null)\b/y, 'l'],
  ],
  bash: [
    [/#.*/y, 'c'],
    [/"(?:\\.|[^"\\])*"|'[^']*'/y, 's'],
    [/\$\w+/y, 'p'],
    [/\b(?:curl|export|echo)\b/y, 'f'],
    [/(?<=\s)-{1,2}[\w-]+/y, 'k'],
    [/https?:\S+/y, 's'],
  ],
  python: [
    [/#.*/y, 'c'],
    [/f?"(?:\\.|[^"\\])*"/y, 's'],
    [/\b(?:import|from|def|return|for|in|if|else|with|as|print)\b/y, 'k'],
    [/\b(?:True|False|None)\b/y, 'l'],
    [/\b\d+(?:\.\d+)?\b/y, 'n'],
    [/\b\w+(?=\()/y, 'f'],
  ],
  js: [
    [/\/\/.*/y, 'c'],
    [/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/y, 's'],
    [/\b(?:const|let|await|async|return|import|from|if|else|new|function)\b/y, 'k'],
    [/\b(?:true|false|null)\b/y, 'l'],
    [/\b\d+(?:\.\d+)?\b/y, 'n'],
    [/\b\w+(?=\()/y, 'f'],
    [/\b\w+(?=:)/y, 'p'],
  ],
  sql: [
    [/--.*/y, 'c'],
    [/'(?:''|[^'])*'/y, 's'],
    [/\b(?:create|role|login|password|grant|usage|select|on|all|tables|in|schema|to)\b/iy, 'k'],
    [/\b\d+(?:\.\d+)?\b/y, 'n'],
  ],
};

export interface Piece {
  /** Where it starts. */
  at: number;
  text: string;
  tone?: Tone;
}
/** Put back together, the pieces are exactly what was given. */
export function highlight(source: string, language: Language): Piece[] {
  const pieces: Piece[] = [];
  const word = /\w+/y;
  let at = 0;
  while (at < source.length) {
    let text = '';
    let tone: Tone | undefined;
    for (const [rule, name] of RULES[language]) {
      rule.lastIndex = at;
      text = rule.exec(source)?.[0] ?? '';
      if (text) {
        tone = name;
        break;
      }
    }
    if (!text) {
      word.lastIndex = at;
      text = word.exec(source)?.[0] ?? source.charAt(at);
    }
    const before = pieces.at(-1);
    if (!tone && before && !before.tone) before.text += text;
    else pieces.push({ at, text, ...(tone ? { tone } : {}) });
    at += text.length;
  }
  return pieces;
}
