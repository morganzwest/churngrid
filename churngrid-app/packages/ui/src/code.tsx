'use client';
import { Copy } from 'lucide-react';
import { Button } from './button.tsx';
import { highlight, type Language } from './highlight.ts';
import { useToast } from './overlay.tsx';

/** Code is always coloured and can always be copied (FR-8). */
export function Code(props: { language: Language; children: string }) {
  const say = useToast();
  const copy = () =>
    navigator.clipboard.writeText(props.children).then(
      () => say('Copied'),
      () => say('Your browser blocked copying. Select the text and copy it instead.', 'bad'),
    );
  return (
    <div className="codebox">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long lines have to be scrolled by keyboard too */}
      <pre className="code" tabIndex={0}>
        <code>
          {highlight(props.children, props.language).map((p) =>
            p.tone ? (
              <span key={p.at} className={`t-${p.tone}`}>
                {p.text}
              </span>
            ) : (
              p.text
            ),
          )}
        </code>
      </pre>
      <Button small icon={Copy} label="Copy" onClick={copy} />
    </div>
  );
}
